import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { signHs256Jwt, verifyHs256Jwt } from '../_shared/jwt.ts';
import { hashPasscode, verifyPasscode } from '../_shared/passcode.ts';
import { consumeRateLimit } from '../_shared/rateLimit.ts';
import { extractClientIp, handlePreflight, jsonResponse } from '../_shared/security.ts';
import { authenticateRequest, createAdminClient } from '../_shared/supabase.ts';

const MAX_ROOM_PARTICIPANTS = (() => {
  const raw = Number(Deno.env.get('MAX_ROOM_PARTICIPANTS') ?? '');
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 12;
})();

const COLLAB_COLORS = [
  '#2563eb',
  '#059669',
  '#d97706',
  '#dc2626',
  '#7c3aed',
  '#0891b2',
  '#db2777',
  '#4f46e5',
];

function secureRandomInt(max: number): number {
  const arr = new Uint32Array(1);
  const limit = Math.floor(0xffffffff / max) * max;
  let val: number;
  do {
    crypto.getRandomValues(arr);
    val = arr[0];
  } while (val >= limit);
  return val % max;
}

function generateRoomCode(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  let prefix = '';
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    prefix += letters[secureRandomInt(letters.length)];
    suffix += digits[secureRandomInt(digits.length)];
  }
  return `${prefix}-${suffix}`;
}

function isControllerRole(role: string): boolean {
  return role === 'HOST' || role === 'CO_HOST';
}

function mapParticipant(r: Record<string, unknown>, includeEmail: boolean) {
  return {
    id: String(r.id),
    authUserId: String(r.user_id),
    roomId: String(r.room_id),
    email: includeEmail ? String(r.email ?? '') : '',
    name: String(r.name ?? 'Participant'),
    color: String(r.color ?? '#2563eb'),
    role: String(r.role ?? 'EDITOR'),
    canSpeak: Boolean(r.can_speak),
    forceMuted: Boolean(r.force_muted),
    isMuted: true,
    isSpeaking: false,
    audioLevel: 0,
    handRaised: false,
    handRaisedAt: null,
    canEditDoc: Boolean(r.can_edit_doc),
    canEditSlide: Boolean(r.can_edit_slide),
    online: false,
    joinedAt: new Date(String(r.joined_at ?? Date.now())).getTime(),
  };
}

async function buildRoomSnapshot(
  admin: SupabaseClient,
  roomRow: Record<string, unknown>,
  viewerAuthUserId: string
) {
  const roomId = String(roomRow.id);
  const [{ data: partRows }, { data: chatRows }] = await Promise.all([
    admin
      .from('participants')
      .select('*')
      .eq('room_id', roomId)
      .order('joined_at', { ascending: true }),
    admin
      .from('chat_messages')
      .select('*')
      .eq('room_id', roomId)
      .order('created_at', { ascending: true })
      .limit(120),
  ]);

  const viewerPart = (partRows ?? []).find((p) => String(p.user_id) === viewerAuthUserId);
  const isController =
    String(roomRow.host_user_id) === viewerAuthUserId ||
    isControllerRole(String(viewerPart?.role ?? ''));

  let auditLogs: Array<Record<string, unknown>> = [];
  if (isController) {
    const { data: logs } = await admin
      .from('audit_logs')
      .select('id, room_id, actor_name, action, details, created_at')
      .eq('room_id', roomId)
      .order('created_at', { ascending: false })
      .limit(60);
    auditLogs = (logs ?? []).map((l) => ({
      id: l.id,
      roomId: l.room_id,
      actorName: l.actor_name,
      action: l.action,
      details: l.details,
      createdAt: new Date(String(l.created_at)).getTime(),
    }));
  }

  return {
    id: roomId,
    code: String(roomRow.code),
    title: String(roomRow.title),
    agenda: String(roomRow.agenda ?? ''),
    hasPasscode: Boolean(roomRow.has_passcode),
    hostId: String(roomRow.host_participant_id),
    hostAuthUserId: String(roomRow.host_user_id),
    status: String(roomRow.status),
    createdAt: new Date(String(roomRow.created_at)).getTime(),
    endedAt: roomRow.ended_at ? new Date(String(roomRow.ended_at)).getTime() : null,
    policies: (roomRow.policies_json ?? {}) as Record<string, unknown>,
    presenter: (roomRow.presenter_json ?? {}) as Record<string, unknown>,
    participants: (partRows ?? []).map((p) =>
      mapParticipant(p, isController || String(p.user_id) === viewerAuthUserId)
    ),
    waitingRoom: [],
    chat: (chatRows ?? []).map((m) => ({
      id: m.id,
      roomId: m.room_id,
      senderId: m.sender_participant_id,
      senderName: m.sender_name,
      senderRole: m.sender_role,
      content: m.content,
      isDecision: Boolean(m.is_decision),
      createdAt: new Date(String(m.created_at)).getTime(),
    })),
    auditLogs,
  };
}

function sanitizePolicies(raw: unknown, waitingRoomEnabledFallback: unknown, allowSelfUnmuteFallback: unknown) {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const durationHours =
    input.durationHours === 1 || input.durationHours === 2 || input.durationHours === 3
      ? input.durationHours
      : null;
  return {
    waitingRoomEnabled: Boolean(input.waitingRoomEnabled ?? waitingRoomEnabledFallback),
    isLocked: Boolean(input.isLocked ?? false),
    allowSelfUnmute:
      input.allowSelfUnmute !== undefined
        ? Boolean(input.allowSelfUnmute)
        : allowSelfUnmuteFallback !== undefined
          ? Boolean(allowSelfUnmuteFallback)
          : true,
    docLocked: Boolean(input.docLocked ?? false),
    slidesLocked: Boolean(input.slidesLocked ?? false),
    lockFreeRoam: Boolean(input.lockFreeRoam ?? false),
    priorityAudioDucking:
      input.priorityAudioDucking !== undefined ? Boolean(input.priorityAudioDucking) : true,
    allowParticipantTools:
      input.allowParticipantTools !== undefined ? Boolean(input.allowParticipantTools) : true,
    toolsPermissionOverrides: {},
    durationHours,
    scheduledEndAt: durationHours ? Date.now() + durationHours * 60 * 60 * 1000 : null,
  };
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed.' }, 405);
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth) {
      return jsonResponse(req, { error: 'Authentication required.' }, 401);
    }

    const admin = createAdminClient();
    const userId = auth.authUser.userId;
    const ip = extractClientIp(req);
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '').trim();

    if (action === 'list') {
      // Only rooms the caller hosts or participates in (never leak strangers' rooms)
      const [{ data: myParts }, { data: hosted }] = await Promise.all([
        admin.from('participants').select('room_id').eq('user_id', userId),
        admin.from('rooms').select('id').eq('host_user_id', userId),
      ]);
      const roomIds = Array.from(
        new Set([
          ...(myParts ?? []).map((p) => String(p.room_id)),
          ...(hosted ?? []).map((r) => String(r.id)),
        ])
      );
      if (roomIds.length === 0) return jsonResponse(req, { rooms: [] });

      const { data: rooms, error } = await admin
        .from('rooms')
        .select('id, code, title, agenda, has_passcode, policies_json, host_user_id, created_at, participants(count)')
        .in('id', roomIds)
        .eq('status', 'ACTIVE')
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;

      return jsonResponse(req, {
        rooms: (rooms ?? []).map((r) => {
          const policies = (r.policies_json ?? {}) as Record<string, unknown>;
          const rel = r.participants as unknown as Array<{ count?: number }> | { count?: number } | null;
          const count = Array.isArray(rel) ? rel[0]?.count : rel?.count;
          return {
            id: r.id,
            code: r.code,
            title: r.title,
            agenda: r.agenda,
            hasPasscode: Boolean(r.has_passcode),
            waitingRoomEnabled: Boolean(policies.waitingRoomEnabled),
            isLocked: Boolean(policies.isLocked),
            hostAuthUserId: r.host_user_id,
            createdAt: new Date(r.created_at).getTime(),
            participantCount: typeof count === 'number' && count > 0 ? count : 1,
          };
        }),
      });
    }

    if (action === 'create') {
      const rl = await consumeRateLimit(admin, `ef:room:create:${userId}`, 60_000, 30, true);
      if (!rl.allowed) {
        return jsonResponse(
          req,
          { error: 'Too many rooms created. Please slow down.', retryAfterSec: rl.retryAfterSec },
          429,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }

      const rawTitle = body.title;
      if (typeof rawTitle !== 'string' || !rawTitle.trim()) {
        return jsonResponse(req, { error: 'Meeting title is required.' }, 400);
      }

      const roomId = `rm-${crypto.randomUUID()}`;
      let code = generateRoomCode();
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const { data: dup } = await admin
          .from('rooms')
          .select('id')
          .ilike('code', code)
          .maybeSingle();
        if (!dup) break;
        code = generateRoomCode();
      }

      const hostId = `usr-${crypto.randomUUID().slice(0, 10)}`;
      const nowIso = new Date().toISOString();
      const cleanTitle = rawTitle.trim().slice(0, 120);
      const cleanAgenda = typeof body.agenda === 'string' ? body.agenda.trim().slice(0, 500) : '';
      const rawPasscode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
      const policies = sanitizePolicies(body.policies, body.waitingRoomEnabled, body.allowSelfUnmute);
      const presenter = {
        presenterId: hostId,
        activeWorkspace: body.initialWorkspace === 'doc' ? 'doc' : 'slides',
        activeSlideIndex: 0,
        syncVersion: 1,
      };

      // Verify signing secret before mutating database
      const token = await signHs256Jwt({
        roomId,
        roomCode: code,
        userId: hostId,
        authUserId: userId,
        email: auth.authUser.email,
        name: auth.authUser.name,
      });

      const { error: rmErr } = await admin.from('rooms').insert({
        id: roomId,
        code,
        title: cleanTitle,
        agenda: cleanAgenda,
        has_passcode: Boolean(rawPasscode),
        host_user_id: userId,
        host_participant_id: hostId,
        policies_json: policies,
        presenter_json: presenter,
        status: 'ACTIVE',
        created_at: nowIso,
      });
      if (rmErr) throw rmErr;

      if (rawPasscode) {
        const passcodeHash = await hashPasscode(rawPasscode);
        const { error: secErr } = await admin.rpc('set_room_passcode', {
          p_room_id: roomId,
          p_hash: passcodeHash,
        });
        if (secErr) throw secErr;
      }

      // Create empty room_documents row (real-time server seeds initial blank Yjs doc on first load)
      const { error: docErr } = await admin.from('room_documents').upsert(
        {
          room_id: roomId,
          doc_state_b64: '',
          slides_state_b64: '',
          updated_at: nowIso,
        },
        { onConflict: 'room_id' }
      );
      if (docErr) {
        await admin.from('rooms').delete().eq('id', roomId);
        throw docErr;
      }

      const { error: hostErr } = await admin.from('participants').insert({
        id: hostId,
        room_id: roomId,
        user_id: userId,
        email: auth.authUser.email,
        name: auth.authUser.name,
        color: COLLAB_COLORS[0],
        role: 'HOST',
        can_speak: true,
        force_muted: false,
        can_edit_doc: true,
        can_edit_slide: true,
        joined_at: nowIso,
      });
      if (hostErr) {
        await admin.from('rooms').delete().eq('id', roomId);
        throw hostErr;
      }

      const { error: audErr } = await admin.from('audit_logs').insert({
        id: `aud-${crypto.randomUUID().slice(0, 8)}`,
        room_id: roomId,
        actor_user_id: userId,
        actor_name: auth.authUser.name,
        action: 'ROOM_CREATED',
        details: `Created (${code})`,
        created_at: nowIso,
      });
      if (audErr) {
        console.warn('[voxboard-rooms] audit_logs insert warning:', audErr.message);
      }

      const { data: freshRoom } = await admin
        .from('rooms')
        .select('*')
        .eq('id', roomId)
        .single();

      return jsonResponse(
        req,
        {
          token,
          participantId: hostId,
          room: await buildRoomSnapshot(admin, freshRoom!, userId),
        },
        201
      );
    }

    if (action === 'join') {
      const rl = await consumeRateLimit(admin, `ef:room:join:${ip}`, 60_000, 30, true);
      if (!rl.allowed) {
        return jsonResponse(
          req,
          { error: 'Too many join attempts. Please slow down.', retryAfterSec: rl.retryAfterSec },
          429,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }

      const code = String(body.code ?? '').trim().toUpperCase();
      if (!code || code.length > 32) {
        return jsonResponse(req, { error: 'Valid room code is required.' }, 400);
      }

      const { data: roomRow } = await admin
        .from('rooms')
        .select('*')
        .ilike('code', code)
        .maybeSingle();
      if (!roomRow) {
        return jsonResponse(req, { error: 'Room not found.' }, 404);
      }
      if (roomRow.status === 'ENDED') {
        return jsonResponse(req, { error: 'Meeting has ended.' }, 410);
      }

      const roomId = String(roomRow.id);
      const policies = (roomRow.policies_json ?? {}) as Record<string, unknown>;
      const bannedIds = Array.isArray(policies.bannedUserIds)
        ? policies.bannedUserIds.map((v) => String(v))
        : [];
      if (bannedIds.includes(userId)) {
        return jsonResponse(
          req,
          { error: 'You were removed from this meeting by the host.' },
          403
        );
      }

      const { data: existingPart } = await admin
        .from('participants')
        .select('*')
        .eq('room_id', roomId)
        .eq('user_id', userId)
        .maybeSingle();

      if (existingPart) {
        const token = await signHs256Jwt({
          roomId,
          roomCode: String(roomRow.code),
          userId: String(existingPart.id),
          authUserId: userId,
          email: String(existingPart.email ?? auth.authUser.email),
          name: String(existingPart.name ?? auth.authUser.name),
        });
        return jsonResponse(req, {
          status: 'ACTIVE',
          token,
          participantId: String(existingPart.id),
          room: await buildRoomSnapshot(admin, roomRow, userId),
        });
      }

      if (policies.isLocked) {
        return jsonResponse(req, { error: 'Meeting is locked by the host.' }, 423);
      }

      // Check capacity before waiting-room/insert so P2P WebRTC mesh stays within benchmarked limit (12).
      const { count: currentCount } = await admin
        .from('participants')
        .select('*', { count: 'exact', head: true })
        .eq('room_id', roomId);
      if ((currentCount ?? 0) >= MAX_ROOM_PARTICIPANTS) {
        return jsonResponse(
          req,
          { error: `Meeting is full (maximum ${MAX_ROOM_PARTICIPANTS} participants).` },
          409
        );
      }

      if (roomRow.has_passcode) {
        const passcode = typeof body.passcode === 'string' ? body.passcode.trim() : '';
        if (!passcode) {
          return jsonResponse(req, { error: 'Passcode required to join this room.' }, 401);
        }

        // Strict per-room brute-force lockout (5 attempts / 5 min per user, 15 per IP)
        const [uAttempt, ipAttempt] = await Promise.all([
          consumeRateLimit(admin, `ef:pass:${roomId}:u:${userId}`, 300_000, 5, true),
          consumeRateLimit(admin, `ef:pass:${roomId}:ip:${ip}`, 300_000, 15, true),
        ]);
        if (!uAttempt.allowed || !ipAttempt.allowed) {
          const retryAfter = Math.max(uAttempt.retryAfterSec, ipAttempt.retryAfterSec);
          return jsonResponse(
            req,
            { error: 'Too many passcode attempts. Please wait before trying again.', retryAfterSec: retryAfter },
            429,
            { 'Retry-After': String(retryAfter) }
          );
        }

        const { data: storedHash } = await admin.rpc('get_room_passcode_hash', {
          p_room_id: roomId,
        });
        const valid =
          typeof storedHash === 'string' && storedHash.length > 0
            ? await verifyPasscode(passcode, storedHash)
            : false;
        if (!valid) {
          return jsonResponse(req, { error: 'Invalid passcode.' }, 401);
        }
      }

      if (policies.waitingRoomEnabled) {
        const waitId = `wait-${crypto.randomUUID().slice(0, 10)}`;
        const ticketToken = await signHs256Jwt(
          {
            roomId,
            roomCode: String(roomRow.code),
            userId: waitId,
            authUserId: userId,
            email: auth.authUser.email,
            name: auth.authUser.name,
            waiting: true,
          },
          3600
        );
        await admin.from('audit_logs').insert({
          id: `aud-${crypto.randomUUID().slice(0, 8)}`,
          room_id: roomId,
          actor_user_id: userId,
          actor_name: auth.authUser.name,
          action: 'ENTERED_LOBBY',
          details: 'Waiting for admission',
          created_at: new Date().toISOString(),
        });
        return jsonResponse(
          req,
          {
            status: 'WAITING',
            ticketToken,
            waitId,
            roomMeta: {
              code: String(roomRow.code),
              title: String(roomRow.title),
              agenda: String(roomRow.agenda ?? ''),
            },
          },
          202
        );
      }

      // Never allow self-requested HOST / CO_HOST / PRESENTER roles
      const role = body.requestedRole === 'VIEWER' ? 'VIEWER' : 'EDITOR';
      const isEditorCapable = role !== 'VIEWER';

      const participantId = `usr-${crypto.randomUUID().slice(0, 10)}`;
      const color = COLLAB_COLORS[(currentCount ?? 0) % COLLAB_COLORS.length];
      const nowIso = new Date().toISOString();

      const { error: partErr } = await admin.from('participants').insert({
        id: participantId,
        room_id: roomId,
        user_id: userId,
        email: auth.authUser.email,
        name: auth.authUser.name,
        color,
        role,
        can_speak: Boolean(policies.allowSelfUnmute ?? true),
        force_muted: false,
        can_edit_doc: isEditorCapable,
        can_edit_slide: isEditorCapable,
        joined_at: nowIso,
      });
      if (partErr) throw partErr;

      const { error: joinAudErr } = await admin.from('audit_logs').insert({
        id: `aud-${crypto.randomUUID().slice(0, 8)}`,
        room_id: roomId,
        actor_user_id: userId,
        actor_name: auth.authUser.name,
        action: 'JOINED_MEETING',
        details: role,
        created_at: nowIso,
      });
      if (joinAudErr) {
        console.warn('[voxboard-rooms] join audit_logs insert warning:', joinAudErr.message);
      }

      const token = await signHs256Jwt({
        roomId,
        roomCode: String(roomRow.code),
        userId: participantId,
        authUserId: userId,
        email: auth.authUser.email,
        name: auth.authUser.name,
      });

      return jsonResponse(req, {
        status: 'ACTIVE',
        token,
        participantId,
        room: await buildRoomSnapshot(admin, roomRow, userId),
      });
    }

    if (action === 'session') {
      const roomToken = String(body.roomToken ?? req.headers.get('x-room-token') ?? '');
      const payload = await verifyHs256Jwt<Record<string, unknown>>(roomToken);
      if (!payload || payload.waiting || payload.authUserId !== userId) {
        return jsonResponse(req, { error: 'Invalid room session.' }, 401);
      }
      const code = String(body.code ?? '').trim().toUpperCase();
      const { data: roomRow } = await admin
        .from('rooms')
        .select('*')
        .ilike('code', code)
        .maybeSingle();
      if (!roomRow || roomRow.id !== payload.roomId) {
        return jsonResponse(req, { error: 'Meeting room not found.' }, 404);
      }
      if (roomRow.status === 'ENDED') {
        return jsonResponse(req, { error: 'Meeting has ended.' }, 410);
      }
      const { data: participant } = await admin
        .from('participants')
        .select('id')
        .eq('room_id', roomRow.id)
        .eq('id', String(payload.userId))
        .maybeSingle();
      if (!participant) {
        return jsonResponse(req, { error: 'Participant no longer in room.' }, 403);
      }
      return jsonResponse(req, {
        participantId: participant.id,
        room: await buildRoomSnapshot(admin, roomRow, userId),
      });
    }

    if (action === 'export_url') {
      const rl = await consumeRateLimit(admin, `ef:export:${userId}`, 60_000, 20, true);
      if (!rl.allowed) {
        return jsonResponse(req, { error: 'Rate limit exceeded.' }, 429, {
          'Retry-After': String(rl.retryAfterSec),
        });
      }

      const code = String(body.code ?? '').trim().toUpperCase();
      const format = body.format === 'pptx' ? 'pptx' : 'docx';
      const fileName = format === 'pptx' ? 'slides.pptx' : 'document.docx';

      const { data: roomRow } = await admin
        .from('rooms')
        .select('id, title, code, host_user_id, status')
        .ilike('code', code)
        .maybeSingle();
      if (!roomRow) return jsonResponse(req, { error: 'Room not found.' }, 404);

      const isHost = roomRow.host_user_id === userId;
      let isMember = isHost;
      if (!isMember) {
        const { data: p } = await admin
          .from('participants')
          .select('id')
          .eq('room_id', roomRow.id)
          .eq('user_id', userId)
          .maybeSingle();
        isMember = Boolean(p);
      }
      if (!isMember) return jsonResponse(req, { error: 'Access denied.' }, 403);

      const objectPath = `${roomRow.id}/${fileName}`;
      const { data: signed, error: signErr } = await admin.storage
        .from('room-exports')
        .createSignedUrl(objectPath, 60, {
          download: `${String(roomRow.title).replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '_') || roomRow.code}.${format}`,
        });
      if (signErr || !signed?.signedUrl) {
        return jsonResponse(req, { url: null, available: false });
      }
      return jsonResponse(req, { url: signed.signedUrl, expiresIn: 60, available: true });
    }

    if (action === 'delete') {
      const rl = await consumeRateLimit(admin, `ef:room:delete:${userId}`, 60_000, 20, true);
      if (!rl.allowed) {
        return jsonResponse(
          req,
          { error: 'Too many delete requests. Please slow down.', retryAfterSec: rl.retryAfterSec },
          429,
          { 'Retry-After': String(rl.retryAfterSec) }
        );
      }

      const code = String(body.code ?? '').trim().toUpperCase();
      if (!code || code.length > 32) {
        return jsonResponse(req, { error: 'Valid room code is required.' }, 400);
      }

      const { data: roomRow } = await admin
        .from('rooms')
        .select('id, code, host_user_id')
        .ilike('code', code)
        .maybeSingle();
      if (!roomRow) {
        return jsonResponse(req, { error: 'Meeting not found.' }, 404);
      }
      if (roomRow.host_user_id !== userId) {
        return jsonResponse(req, { error: 'Only the meeting host can delete this meeting.' }, 403);
      }

      const roomId = String(roomRow.id);
      try {
        await admin.storage
          .from('room-exports')
          .remove([`${roomId}/document.docx`, `${roomId}/slides.pptx`]);
      } catch {
        // Best-effort storage cleanup
      }

      // ON DELETE CASCADE removes participants, room_documents, meeting_files,
      // chat_messages, audit_logs, and private.room_secrets automatically.
      const { error: delErr } = await admin
        .from('rooms')
        .delete()
        .eq('id', roomId)
        .eq('host_user_id', userId);
      if (delErr) throw delErr;

      return jsonResponse(req, { ok: true, deletedRoomId: roomId, code: String(roomRow.code) });
    }

    return jsonResponse(req, { error: 'Unknown action.' }, 400);
  } catch (err) {
    if (err instanceof Error && err.message === 'VOXBOARD_SECRET_NOT_CONFIGURED') {
      return jsonResponse(
        req,
        {
          error:
            'Edge Function secret VOXBOARD_SECRET is not configured yet. Add it in Supabase Dashboard > Edge Functions > Secrets (matching server .env VOXBOARD_SECRET).',
        },
        503
      );
    }
    const detail =
      err instanceof Error
        ? err.message
        : typeof err === 'object' && err !== null
          ? JSON.stringify(err)
          : String(err);
    console.error('[voxboard-rooms] error:', detail);
    return jsonResponse(req, { error: 'Unable to process room request.' }, 500);
  }
});
