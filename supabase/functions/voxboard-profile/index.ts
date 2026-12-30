import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { handlePreflight, jsonResponse } from '../_shared/security.ts';
import { authenticateRequest, createAdminClient } from '../_shared/supabase.ts';
import { consumeRateLimit } from '../_shared/rateLimit.ts';

function formatUser(profile: Record<string, unknown>) {
  return {
    id: String(profile.id),
    email: String(profile.email ?? ''),
    name: String(profile.display_name ?? 'User'),
    defaultMicDeviceId: String(profile.default_mic_device_id ?? ''),
    joinMuted: Boolean(profile.join_muted),
    pushToTalk: Boolean(profile.push_to_talk),
    createdAt: new Date(String(profile.created_at ?? Date.now())).getTime(),
  };
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'GET' && req.method !== 'PATCH' && req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed.' }, 405);
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth) {
      return jsonResponse(req, { error: 'Authentication required.' }, 401);
    }

    const admin = createAdminClient();
    const rl = await consumeRateLimit(admin, `ef:profile:${auth.authUser.userId}`, 60_000, 60);
    if (!rl.allowed) {
      return jsonResponse(
        req,
        { error: 'Rate limit exceeded. Please slow down.', retryAfterSec: rl.retryAfterSec },
        429,
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }

    if (req.method === 'GET') {
      const { data: existing, error: selErr } = await auth.userClient
        .from('profiles')
        .select('*')
        .eq('id', auth.authUser.userId)
        .maybeSingle();
      if (selErr) throw selErr;

      if (existing) {
        return jsonResponse(req, { user: formatUser(existing) });
      }

      const { data: created, error: insErr } = await auth.userClient
        .from('profiles')
        .upsert(
          {
            id: auth.authUser.userId,
            email: auth.authUser.email,
            display_name: auth.authUser.name,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        )
        .select('*')
        .single();
      if (insErr) throw insErr;
      return jsonResponse(req, { user: formatUser(created) });
    }

    // PATCH or POST (supports supabase.functions.invoke)
    const body = (await req.json().catch(() => ({}))) as {
      action?: string;
      displayName?: unknown;
      defaultMicDeviceId?: unknown;
      joinMuted?: unknown;
      pushToTalk?: unknown;
    };

    if (req.method === 'POST' && body.action === 'get') {
      const { data: existing, error: selErr } = await auth.userClient
        .from('profiles')
        .select('*')
        .eq('id', auth.authUser.userId)
        .maybeSingle();
      if (selErr) throw selErr;
      if (existing) {
        return jsonResponse(req, { user: formatUser(existing) });
      }
      const { data: created, error: insErr } = await auth.userClient
        .from('profiles')
        .upsert(
          {
            id: auth.authUser.userId,
            email: auth.authUser.email,
            display_name: auth.authUser.name,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'id' }
        )
        .select('*')
        .single();
      if (insErr) throw insErr;
      return jsonResponse(req, { user: formatUser(created) });
    }

    const { data: existing } = await auth.userClient
      .from('profiles')
      .select('display_name')
      .eq('id', auth.authUser.userId)
      .maybeSingle();

    const cleanDisplayName =
      typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim().slice(0, 80)
        : existing?.display_name || auth.authUser.name;

    const patch: Record<string, unknown> = {
      id: auth.authUser.userId,
      email: auth.authUser.email,
      display_name: cleanDisplayName,
      updated_at: new Date().toISOString(),
    };
    if (typeof body.defaultMicDeviceId === 'string') {
      patch.default_mic_device_id = body.defaultMicDeviceId.slice(0, 128);
    }
    if (typeof body.joinMuted === 'boolean') {
      patch.join_muted = body.joinMuted;
    }
    if (typeof body.pushToTalk === 'boolean') {
      patch.push_to_talk = body.pushToTalk;
    }

    const { data: updated, error: upErr } = await auth.userClient
      .from('profiles')
      .upsert(patch, { onConflict: 'id' })
      .select('*')
      .single();
    if (upErr) throw upErr;

    return jsonResponse(req, { user: formatUser(updated) });
  } catch (err) {
    console.error('[voxboard-profile] error:', err instanceof Error ? err.message : String(err));
    return jsonResponse(req, { error: 'Unable to process profile request.' }, 500);
  }
});
