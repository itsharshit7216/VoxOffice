import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { extractClientIp, handlePreflight, jsonResponse } from '../_shared/security.ts';
import { authenticateRequest, createAdminClient } from '../_shared/supabase.ts';
import { consumeRateLimit } from '../_shared/rateLimit.ts';

function normalizeLang(raw: unknown): string {
  const code = String(raw ?? 'en').split('-')[0].trim().toLowerCase();
  return /^[a-z]{2,3}$/.test(code) ? code : 'en';
}

Deno.serve(async (req: Request) => {
  const preflight = handlePreflight(req);
  if (preflight) return preflight;

  if (req.method !== 'POST') {
    return jsonResponse(req, { error: 'Method not allowed. Use POST with action.' }, 405);
  }

  try {
    const auth = await authenticateRequest(req);
    if (!auth) {
      return jsonResponse(req, { error: 'Authentication required.' }, 401);
    }

    const admin = createAdminClient();
    const userId = auth.authUser.userId;
    const ip = extractClientIp(req);

    const rl = await consumeRateLimit(admin, `ef:workspace:${userId}`, 60_000, 120);
    if (!rl.allowed) {
      return jsonResponse(
        req,
        { error: 'Rate limit exceeded.', retryAfterSec: rl.retryAfterSec },
        429,
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }

    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? '').trim();

    if (action === 'files') {
      const { data: myParts } = await auth.userClient
        .from('participants')
        .select('room_id')
        .eq('user_id', userId);
      const memberRoomIds = Array.from(new Set((myParts ?? []).map((p) => String(p.room_id))));

      let query = auth.userClient
        .from('rooms')
        .select('id, code, title, status, host_user_id, created_at, room_documents(updated_at)')
        .order('created_at', { ascending: false })
        .limit(40);

      if (memberRoomIds.length > 0) {
        query = query.or(`host_user_id.eq.${userId},id.in.(${memberRoomIds.join(',')})`);
      } else {
        query = query.eq('host_user_id', userId);
      }

      const { data, error } = await query;
      if (error) throw error;

      const files = (data ?? []).map((r) => {
        const docRel = r.room_documents as unknown as
          | { updated_at: string }
          | Array<{ updated_at: string }>
          | null;
        const updatedStr = Array.isArray(docRel) ? docRel[0]?.updated_at : docRel?.updated_at;
        return {
          roomId: r.id,
          code: r.code,
          title: r.title,
          status: r.status,
          isHost: r.host_user_id === userId,
          createdAt: new Date(r.created_at).getTime(),
          updatedAt: updatedStr ? new Date(updatedStr).getTime() : new Date(r.created_at).getTime(),
        };
      });

      return jsonResponse(req, { files });
    }

    if (action === 'history') {
      const { data: myParts } = await auth.userClient
        .from('participants')
        .select('room_id, role')
        .eq('user_id', userId);

      const roleByRoom = new Map<string, string>();
      for (const p of myParts ?? []) {
        roleByRoom.set(String(p.room_id), String(p.role));
      }
      const memberRoomIds = Array.from(roleByRoom.keys());

      let query = auth.userClient
        .from('rooms')
        .select('id, code, title, agenda, status, host_user_id, created_at, ended_at')
        .order('created_at', { ascending: false })
        .limit(25);

      if (memberRoomIds.length > 0) {
        query = query.or(`host_user_id.eq.${userId},id.in.(${memberRoomIds.join(',')})`);
      } else {
        query = query.eq('host_user_id', userId);
      }

      const { data: rooms, error } = await query;
      if (error) throw error;

      const history = await Promise.all(
        (rooms ?? []).map(async (r) => {
          const isHost = r.host_user_id === userId;
          const myRole = roleByRoom.get(r.id);
          const isController = isHost || myRole === 'HOST' || myRole === 'CO_HOST';

          const [{ data: msgs }, logsRes, { count: partCount }, { data: mFiles }] = await Promise.all([
            auth.userClient
              .from('chat_messages')
              .select('id, room_id, sender_participant_id, sender_name, sender_role, content, is_decision, created_at')
              .eq('room_id', r.id)
              .eq('is_decision', true)
              .order('created_at', { ascending: true }),
            isController
              ? auth.userClient
                  .from('audit_logs')
                  .select('id, room_id, actor_name, action, details, created_at')
                  .eq('room_id', r.id)
                  .order('created_at', { ascending: false })
                  .limit(20)
              : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
            auth.userClient
              .from('participants')
              .select('*', { count: 'exact', head: true })
              .eq('room_id', r.id),
            auth.userClient
              .from('meeting_files')
              .select('id, workspace, title, owner_user_id, owner_name, updated_at')
              .eq('room_id', r.id)
              .order('updated_at', { ascending: false }),
          ]);

          return {
            roomId: r.id,
            code: r.code,
            title: r.title,
            agenda: r.agenda,
            status: r.status,
            isHost,
            createdAt: new Date(r.created_at).getTime(),
            endedAt: r.ended_at ? new Date(r.ended_at).getTime() : null,
            participantCount: partCount ?? 0,
            decisions: (msgs ?? []).map((m) => ({
              id: m.id,
              roomId: m.room_id,
              senderId: m.sender_participant_id,
              senderName: m.sender_name,
              senderRole: m.sender_role,
              content: m.content,
              isDecision: m.is_decision,
              createdAt: new Date(m.created_at).getTime(),
            })),
            auditLogs: (logsRes.data ?? []).map((l) => ({
              id: l.id,
              roomId: l.room_id,
              actorName: l.actor_name,
              action: l.action,
              details: l.details,
              createdAt: new Date(String(l.created_at)).getTime(),
            })),
            meetingFiles: (mFiles ?? []).map((f) => ({
              id: String(f.id),
              workspace: f.workspace === 'slides' ? 'slides' : 'doc',
              title: String(f.title ?? 'Untitled'),
              ownerAuthUserId: String(f.owner_user_id ?? ''),
              ownerName: String(f.owner_name ?? 'User'),
              updatedAt: new Date(String(f.updated_at)).getTime(),
              canDelete: isHost || String(f.owner_user_id ?? '') === userId,
            })),
          };
        })
      );

      return jsonResponse(req, { history });
    }

    if (action === 'contacts') {
      // Strictly scoped to co-participants inside rooms the caller actually joined
      const [{ data: myParts }, { data: hostedRooms }] = await Promise.all([
        auth.userClient.from('participants').select('room_id').eq('user_id', userId),
        auth.userClient.from('rooms').select('id').eq('host_user_id', userId),
      ]);
      const roomIds = Array.from(
        new Set([
          ...(myParts ?? []).map((p) => String(p.room_id)),
          ...(hostedRooms ?? []).map((r) => String(r.id)),
        ])
      );
      if (roomIds.length === 0) {
        return jsonResponse(req, { contacts: [] });
      }

      const { data, error } = await auth.userClient
        .from('participants')
        .select('email, name, color, user_id, joined_at')
        .in('room_id', roomIds)
        .neq('user_id', userId)
        .order('joined_at', { ascending: false })
        .limit(50);
      if (error) throw error;

      const seen = new Map<string, { email: string; name: string; color: string }>();
      for (const row of data ?? []) {
        const cleanEmail = String(row.email ?? '').trim().toLowerCase();
        if (!cleanEmail || seen.has(cleanEmail)) continue;
        seen.set(cleanEmail, {
          email: cleanEmail,
          name: String(row.name || cleanEmail),
          color: String(row.color || '#3f3f46'),
        });
      }
      return jsonResponse(req, { contacts: Array.from(seen.values()) });
    }

    if (action === 'presets_list') {
      const { data, error } = await auth.userClient
        .from('host_presets')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      const presets = (data ?? []).map((r) => ({
        id: r.id,
        authUserId: r.user_id,
        name: r.name,
        initialWorkspace: r.initial_workspace,
        policies: r.policies_json,
        createdAt: new Date(r.created_at).getTime(),
      }));
      return jsonResponse(req, { presets });
    }

    if (action === 'presets_create') {
      const rawName = body.name;
      if (typeof rawName !== 'string' || !rawName.trim()) {
        return jsonResponse(req, { error: 'Preset name is required.' }, 400);
      }
      const p = (body.policies ?? {}) as Record<string, unknown>;
      const preset = {
        id: `pre-${crypto.randomUUID().slice(0, 10)}`,
        authUserId: userId,
        name: rawName.trim().slice(0, 80),
        initialWorkspace: body.initialWorkspace === 'doc' ? 'doc' : 'slides',
        policies: {
          waitingRoomEnabled: Boolean(p.waitingRoomEnabled),
          isLocked: Boolean(p.isLocked),
          allowSelfUnmute: p.allowSelfUnmute !== undefined ? Boolean(p.allowSelfUnmute) : true,
          docLocked: Boolean(p.docLocked),
          slidesLocked: Boolean(p.slidesLocked),
          lockFreeRoam: Boolean(p.lockFreeRoam),
          priorityAudioDucking:
            p.priorityAudioDucking !== undefined ? Boolean(p.priorityAudioDucking) : true,
        },
        createdAt: Date.now(),
      };
      const { error } = await auth.userClient.from('host_presets').insert({
        id: preset.id,
        user_id: userId,
        name: preset.name,
        initial_workspace: preset.initialWorkspace,
        policies_json: preset.policies,
        created_at: new Date(preset.createdAt).toISOString(),
      });
      if (error) throw error;
      return jsonResponse(req, { preset }, 201);
    }

    if (action === 'file_delete') {
      const rlDel = await consumeRateLimit(admin, `ef:file:delete:${userId}`, 60_000, 30, true);
      if (!rlDel.allowed) {
        return jsonResponse(
          req,
          { error: 'Too many file delete requests. Please slow down.' },
          429,
          { 'Retry-After': String(rlDel.retryAfterSec) }
        );
      }

      const fileId = String(body.fileId ?? '').trim();
      if (!fileId || fileId.length > 64) {
        return jsonResponse(req, { error: 'Valid file ID is required.' }, 400);
      }

      const { data: fileRow } = await admin
        .from('meeting_files')
        .select('id, room_id, workspace, owner_user_id')
        .eq('id', fileId)
        .maybeSingle();
      if (!fileRow) {
        return jsonResponse(req, { error: 'File not found.' }, 404);
      }

      const roomId = String(fileRow.room_id);
      const { data: roomRow } = await admin
        .from('rooms')
        .select('id, host_user_id, status')
        .eq('id', roomId)
        .maybeSingle();
      if (!roomRow) {
        return jsonResponse(req, { error: 'Meeting not found.' }, 404);
      }

      const isHost = String(roomRow.host_user_id) === userId;
      const isOwner = String(fileRow.owner_user_id ?? '') === userId;
      if (!isHost && !isOwner) {
        return jsonResponse(
          req,
          { error: 'Only the file owner or meeting host can delete this file.' },
          403
        );
      }

      if (roomRow.status === 'ACTIVE') {
        const { count: siblingCount } = await admin
          .from('meeting_files')
          .select('id', { count: 'exact', head: true })
          .eq('room_id', roomId)
          .eq('workspace', String(fileRow.workspace));
        if ((siblingCount ?? 0) <= 1) {
          return jsonResponse(
            req,
            {
              error: `At least one ${
                fileRow.workspace === 'slides' ? 'PPT' : 'Word'
              } file must remain while the meeting is active. Delete the meeting instead to remove all files.`,
            },
            409
          );
        }
      }

      const { error: delErr } = await admin
        .from('meeting_files')
        .delete()
        .eq('id', fileId)
        .eq('room_id', roomId);
      if (delErr) throw delErr;

      return jsonResponse(req, { ok: true, deletedFileId: fileId, roomId });
    }

    if (action === 'presets_delete') {
      const id = String(body.id ?? '').trim();
      if (!id || id.length > 64) {
        return jsonResponse(req, { error: 'Preset ID is required.' }, 400);
      }
      const { error } = await auth.userClient
        .from('host_presets')
        .delete()
        .eq('id', id)
        .eq('user_id', userId);
      if (error) throw error;
      return jsonResponse(req, { ok: true });
    }

    if (action === 'translate') {
      const [userRl, ipRl] = await Promise.all([
        consumeRateLimit(admin, `ef:translate:u:${userId}`, 60_000, 15, true),
        consumeRateLimit(admin, `ef:translate:ip:${ip}`, 60_000, 30, true),
      ]);
      if (!userRl.allowed || !ipRl.allowed) {
        const retryAfter = Math.max(userRl.retryAfterSec, ipRl.retryAfterSec);
        return jsonResponse(
          req,
          { error: 'Translation rate limit exceeded. Try again shortly.', retryAfterSec: retryAfter },
          429,
          { 'Retry-After': String(retryAfter) }
        );
      }

      const cleanText = typeof body.text === 'string' ? body.text.trim().slice(0, 500) : '';
      const src = normalizeLang(body.sourceLang);
      const dst = normalizeLang(body.targetLang);

      if (!cleanText) {
        return jsonResponse(req, { error: 'Text is required.' }, 400);
      }
      if (src === dst) {
        return jsonResponse(req, {
          translatedText: cleanText,
          sourceLang: src,
          targetLang: dst,
          fallback: false,
        });
      }

      try {
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
          cleanText
        )}&langpair=${encodeURIComponent(`${src}|${dst}`)}`;
        const upstream = await fetch(url, { signal: AbortSignal.timeout(3000) });
        if (upstream.ok) {
          const data = (await upstream.json()) as {
            responseData?: { translatedText?: string };
          };
          const translated = data?.responseData?.translatedText?.trim();
          if (translated) {
            return jsonResponse(req, {
              translatedText: translated,
              sourceLang: src,
              targetLang: dst,
              fallback: false,
            });
          }
        }
      } catch {
        // upstream timeout -> graceful fallback
      }

      return jsonResponse(req, {
        translatedText: `[${dst.toUpperCase()}] ${cleanText}`,
        sourceLang: src,
        targetLang: dst,
        fallback: true,
      });
    }

    return jsonResponse(req, { error: 'Unknown action.' }, 400);
  } catch (err) {
    console.error('[voxboard-workspace] error:', err instanceof Error ? err.message : String(err));
    return jsonResponse(req, { error: 'Unable to process workspace request.' }, 500);
  }
});
