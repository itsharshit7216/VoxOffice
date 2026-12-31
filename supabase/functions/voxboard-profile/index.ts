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
      confirmEmail?: unknown;
      displayName?: unknown;
      defaultMicDeviceId?: unknown;
      joinMuted?: unknown;
      pushToTalk?: unknown;
    };

    if (req.method === 'POST' && body.action === 'delete_account') {
      const delRl = await consumeRateLimit(
        admin,
        `ef:profile:delete:${auth.authUser.userId}`,
        600_000,
        5,
        true
      );
      if (!delRl.allowed) {
        return jsonResponse(
          req,
          { error: 'Too many account deletion attempts. Please try again later.' },
          429,
          { 'Retry-After': String(delRl.retryAfterSec) }
        );
      }

      const confirmEmail =
        typeof body.confirmEmail === 'string' ? body.confirmEmail.trim().toLowerCase() : '';
      const actualEmail = auth.authUser.email.trim().toLowerCase();
      if (!confirmEmail || confirmEmail !== actualEmail) {
        return jsonResponse(
          req,
          { error: 'Please type your exact account email address to confirm deletion.' },
          400
        );
      }

      const uid = auth.authUser.userId;

      // 1. Delete storage exports & all rooms hosted by this user (cascades child tables & room_secrets)
      const { data: hostedRooms } = await admin
        .from('rooms')
        .select('id')
        .eq('host_user_id', uid);
      const hostedIds = (hostedRooms ?? []).map((r) => String(r.id));
      if (hostedIds.length > 0) {
        const exportPaths = hostedIds.flatMap((id) => [
          `${id}/document.docx`,
          `${id}/slides.pptx`,
        ]);
        try {
          await admin.storage.from('room-exports').remove(exportPaths);
        } catch {
          // Best-effort storage cleanup; continue account deletion
        }
        const { error: roomsErr } = await admin
          .from('rooms')
          .delete()
          .eq('host_user_id', uid);
        if (roomsErr) throw roomsErr;
      }

      // 2. Delete user-owned files, presets, participant memberships, and profile row
      const { error: filesErr } = await admin
        .from('meeting_files')
        .delete()
        .eq('owner_user_id', uid);
      if (filesErr) throw filesErr;

      const { error: presetsErr } = await admin
        .from('host_presets')
        .delete()
        .eq('user_id', uid);
      if (presetsErr) throw presetsErr;

      const { error: partsErr } = await admin
        .from('participants')
        .delete()
        .eq('user_id', uid);
      if (partsErr) throw partsErr;

      const { error: profErr } = await admin
        .from('profiles')
        .delete()
        .eq('id', uid);
      if (profErr) throw profErr;

      // 3. Permanently remove Supabase Auth user
      const { error: authDelErr } = await admin.auth.admin.deleteUser(uid);
      if (authDelErr) throw authDelErr;

      return jsonResponse(req, { ok: true });
    }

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
