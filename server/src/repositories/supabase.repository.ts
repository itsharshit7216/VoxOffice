import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../types/database.types.js';
import type {
  AuditEntry,
  ChatMessage,
  MeetingFileMeta,
  Participant,
  PresenterState,
  Role,
  RoomPolicies,
  SharedFileEditSettings,
  WorkspaceTab,
} from '../types/index.js';

export type SbClient = SupabaseClient<Database>;

export interface DbRoomRow {
  id: string;
  code: string;
  title: string;
  agenda: string;
  has_passcode: boolean;
  host_user_id: string;
  host_participant_id: string;
  policies_json: RoomPolicies;
  presenter_json: PresenterState;
  status: 'ACTIVE' | 'ENDED';
  created_at: number;
  ended_at: number | null;
}

function mapRoomRow(r: Database['public']['Tables']['rooms']['Row']): DbRoomRow {
  return {
    id: r.id,
    code: r.code,
    title: r.title,
    agenda: r.agenda,
    has_passcode: r.has_passcode,
    host_user_id: r.host_user_id,
    host_participant_id: r.host_participant_id,
    policies_json: r.policies_json as unknown as RoomPolicies,
    presenter_json: r.presenter_json as unknown as PresenterState,
    status: r.status as 'ACTIVE' | 'ENDED',
    created_at: new Date(r.created_at).getTime(),
    ended_at: r.ended_at ? new Date(r.ended_at).getTime() : null,
  };
}

export async function getUserProfile(sb: SbClient, userId: string) {
  const { data, error } = await sb
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export async function upsertUserProfile(
  sb: SbClient,
  profile: {
    id: string;
    email: string;
    display_name: string;
    default_mic_device_id?: string;
    join_muted?: boolean;
    push_to_talk?: boolean;
  }
) {
  const { data, error } = await sb
    .from('profiles')
    .upsert(
      {
        id: profile.id,
        email: profile.email,
        display_name: profile.display_name,
        ...(profile.default_mic_device_id !== undefined
          ? { default_mic_device_id: profile.default_mic_device_id }
          : {}),
        ...(profile.join_muted !== undefined ? { join_muted: profile.join_muted } : {}),
        ...(profile.push_to_talk !== undefined ? { push_to_talk: profile.push_to_talk } : {}),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'id' }
    )
    .select('*')
    .single();
  if (error) throw new Error(error.message);
  return data;
}

export async function insertRoom(
  sb: SbClient,
  row: {
    id: string;
    code: string;
    title: string;
    agenda: string;
    passcodeHash: string | null;
    hostId: string;
    hostAuthUserId: string;
    policies: RoomPolicies;
    presenter: PresenterState;
    createdAt: number;
  }
): Promise<void> {
  const { error } = await sb.from('rooms').insert({
    id: row.id,
    code: row.code,
    title: row.title,
    agenda: row.agenda,
    has_passcode: Boolean(row.passcodeHash),
    host_user_id: row.hostAuthUserId,
    host_participant_id: row.hostId,
    policies_json: row.policies as unknown as NonNullable<Json>,
    presenter_json: row.presenter as unknown as NonNullable<Json>,
    status: 'ACTIVE',
    created_at: new Date(row.createdAt).toISOString(),
  });
  if (error) throw new Error(error.message);

  if (row.passcodeHash) {
    const { error: secErr } = await sb.rpc('set_room_passcode', {
      p_room_id: row.id,
      p_hash: row.passcodeHash,
    });
    if (secErr) throw new Error(secErr.message);
  }
}

export async function verifyRoomPasscode(
  sb: SbClient,
  roomId: string,
  hash: string
): Promise<boolean> {
  const { data, error } = await sb.rpc('verify_room_passcode', {
    p_room_id: roomId,
    p_hash: hash,
  });
  if (error) return false;
  return Boolean(data);
}

export async function getRoomPasscodeHash(
  sb: SbClient,
  roomId: string
): Promise<string | null> {
  const { data, error } = await (sb as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc('get_room_passcode_hash', {
    p_room_id: roomId,
  });
  if (error || typeof data !== 'string' || !data) return null;
  return data;
}

export async function getRoomByCode(sb: SbClient, code: string): Promise<DbRoomRow | null> {
  const { data, error } = await sb
    .from('rooms')
    .select('*')
    .ilike('code', code.trim())
    .maybeSingle();
  if (error || !data) return null;
  return mapRoomRow(data);
}

export async function getRoomById(sb: SbClient, id: string): Promise<DbRoomRow | null> {
  const { data, error } = await sb.from('rooms').select('*').eq('id', id).maybeSingle();
  if (error || !data) return null;
  return mapRoomRow(data);
}

export async function listRecentActiveRooms(sb: SbClient, authUserId: string, limit = 20) {
  const [{ data: myParts }, { data: hosted }] = await Promise.all([
    sb.from('participants').select('room_id').eq('user_id', authUserId),
    sb.from('rooms').select('id').eq('host_user_id', authUserId),
  ]);
  const roomIds = Array.from(
    new Set([
      ...(myParts ?? []).map((p) => p.room_id),
      ...(hosted ?? []).map((r) => r.id),
    ])
  );
  if (roomIds.length === 0) return [];

  const { data: rooms, error } = await sb
    .from('rooms')
    .select('*, participants(count)')
    .in('id', roomIds)
    .eq('status', 'ACTIVE')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error || !rooms) return [];

  return rooms.map((r) => {
    const policies = r.policies_json as unknown as RoomPolicies;
    const rel = (r as unknown as {
      participants?: Array<{ count?: number }> | { count?: number } | null;
    }).participants;
    const rawCount = Array.isArray(rel) ? rel[0]?.count : rel?.count;
    return {
      id: r.id,
      code: r.code,
      title: r.title,
      agenda: r.agenda,
      hasPasscode: r.has_passcode,
      waitingRoomEnabled: Boolean(policies?.waitingRoomEnabled),
      isLocked: Boolean(policies?.isLocked),
      hostAuthUserId: r.host_user_id,
      createdAt: new Date(r.created_at).getTime(),
      participantCount: typeof rawCount === 'number' && rawCount > 0 ? rawCount : 1,
    };
  });
}

export async function updateRoomGovernance(
  sb: SbClient,
  roomId: string,
  fields: {
    hostId?: string;
    hostAuthUserId?: string;
    policies?: RoomPolicies;
    presenter?: PresenterState;
    status?: 'ACTIVE' | 'ENDED';
    endedAt?: number | null;
    title?: string;
    agenda?: string;
  }
): Promise<boolean> {
  const patch: Database['public']['Tables']['rooms']['Update'] = {};
  if (fields.hostId !== undefined) patch.host_participant_id = fields.hostId;
  if (fields.hostAuthUserId !== undefined) patch.host_user_id = fields.hostAuthUserId;
  if (fields.policies !== undefined)
    patch.policies_json = fields.policies as unknown as NonNullable<Json>;
  if (fields.presenter !== undefined)
    patch.presenter_json = fields.presenter as unknown as NonNullable<Json>;
  if (fields.status !== undefined) patch.status = fields.status;
  if (fields.endedAt !== undefined)
    patch.ended_at = fields.endedAt ? new Date(fields.endedAt).toISOString() : null;
  if (fields.title !== undefined) patch.title = fields.title;
  if (fields.agenda !== undefined) patch.agenda = fields.agenda;

  const { error } = await sb.from('rooms').update(patch).eq('id', roomId);
  if (error) {
    console.error('[Supabase] updateRoomGovernance failed:', error.message);
    return false;
  }
  return true;
}

function isGuestAuthId(authUserId: string | null | undefined): boolean {
  return typeof authUserId === 'string' && authUserId.startsWith('guest:');
}

export async function upsertParticipant(
  sb: SbClient,
  p: Participant,
  throwOnError = false
): Promise<void> {
  if (p.isGuest || isGuestAuthId(p.authUserId)) return;
  const { error } = await sb.from('participants').upsert(
    {
      id: p.id,
      room_id: p.roomId,
      user_id: p.authUserId,
      email: p.email,
      name: p.name,
      color: p.color,
      role: p.role,
      can_speak: p.canSpeak,
      force_muted: p.forceMuted,
      can_edit_doc: p.canEditDoc,
      can_edit_slide: p.canEditSlide,
      joined_at: new Date(p.joinedAt).toISOString(),
    },
    { onConflict: 'id' }
  );
  if (error) {
    console.error('[Supabase] upsertParticipant failed:', error.message);
    if (throwOnError) throw new Error(error.message);
  }
}

export async function deleteParticipant(sb: SbClient, participantId: string): Promise<void> {
  if (participantId.startsWith('gst-')) return;
  const { error } = await sb.from('participants').delete().eq('id', participantId);
  if (error) console.error('[Supabase] deleteParticipant failed:', error.message);
}

export async function loadParticipantsForRoom(
  sb: SbClient,
  roomId: string
): Promise<Participant[]> {
  const { data, error } = await sb
    .from('participants')
    .select('*')
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });
  if (error || !data) return [];

  return data.map((r) => ({
    id: r.id,
    authUserId: r.user_id,
    roomId: r.room_id,
    email: r.email,
    name: r.name,
    color: r.color,
    role: r.role as Role,
    canSpeak: r.can_speak,
    forceMuted: r.force_muted,
    isMuted: true,
    isSpeaking: false,
    audioLevel: 0,
    handRaised: false,
    handRaisedAt: null,
    canEditDoc: r.can_edit_doc,
    canEditSlide: r.can_edit_slide,
    online: false,
    joinedAt: new Date(r.joined_at).getTime(),
  }));
}

export async function saveYjsSnapshot(
  sb: SbClient,
  roomId: string,
  docState: Uint8Array,
  slidesState: Uint8Array
): Promise<boolean> {
  const { error } = await sb.from('room_documents').upsert(
    {
      room_id: roomId,
      doc_state_b64: Buffer.from(docState).toString('base64'),
      slides_state_b64: Buffer.from(slidesState).toString('base64'),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'room_id' }
  );
  if (error) {
    console.error('[Supabase] saveYjsSnapshot failed:', error.message);
    return false;
  }
  return true;
}

export async function loadYjsSnapshot(
  sb: SbClient,
  roomId: string
): Promise<{ docState: Uint8Array; slidesState: Uint8Array } | null> {
  const { data, error } = await sb
    .from('room_documents')
    .select('doc_state_b64, slides_state_b64')
    .eq('room_id', roomId)
    .maybeSingle();
  if (error || !data) return null;

  return {
    docState: data.doc_state_b64
      ? new Uint8Array(Buffer.from(data.doc_state_b64, 'base64'))
      : new Uint8Array(),
    slidesState: data.slides_state_b64
      ? new Uint8Array(Buffer.from(data.slides_state_b64, 'base64'))
      : new Uint8Array(),
  };
}

export interface DbMeetingFileRecord extends MeetingFileMeta {
  stateBytes: Uint8Array;
}

export async function loadMeetingFiles(
  sb: SbClient,
  roomId: string
): Promise<DbMeetingFileRecord[]> {
  const { data, error } = await sb
    .from('meeting_files')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true });
  if (error || !data) return [];

  return data.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    workspace: (r.workspace === 'slides' ? 'slides' : 'doc') as WorkspaceTab,
    title: r.title,
    ownerId: r.owner_participant_id,
    ownerAuthUserId: r.owner_user_id,
    ownerName: r.owner_name,
    controllerId: r.controller_participant_id,
    controllerAuthUserId: r.controller_user_id,
    controllerName: r.controller_name,
    shareSettings: r.share_settings_json as unknown as SharedFileEditSettings,
    stateBytes: r.state_b64
      ? new Uint8Array(Buffer.from(r.state_b64, 'base64'))
      : new Uint8Array(),
    createdAt: new Date(r.created_at).getTime(),
    updatedAt: new Date(r.updated_at).getTime(),
  }));
}

export async function upsertMeetingFile(
  sb: SbClient,
  file: DbMeetingFileRecord
): Promise<boolean> {
  const { error } = await sb.from('meeting_files').upsert(
    {
      id: file.id,
      room_id: file.roomId,
      workspace: file.workspace,
      title: file.title,
      state_b64: Buffer.from(file.stateBytes).toString('base64'),
      owner_participant_id: file.ownerId,
      owner_user_id: file.ownerAuthUserId,
      owner_name: file.ownerName,
      controller_participant_id: file.controllerId,
      controller_user_id:
        file.controllerAuthUserId && !isGuestAuthId(file.controllerAuthUserId)
          ? file.controllerAuthUserId
          : null,
      controller_name: file.controllerName,
      share_settings_json: file.shareSettings as unknown as NonNullable<Json>,
      created_at: new Date(file.createdAt).toISOString(),
      updated_at: new Date(file.updatedAt).toISOString(),
    },
    { onConflict: 'id' }
  );
  if (error) {
    console.error('[Supabase] upsertMeetingFile failed:', error.message);
    return false;
  }
  return true;
}

export async function deleteMeetingFileById(
  sb: SbClient,
  roomId: string,
  fileId: string
): Promise<void> {
  const { error } = await sb
    .from('meeting_files')
    .delete()
    .eq('id', fileId)
    .eq('room_id', roomId);
  if (error) console.error('[Supabase] deleteMeetingFileById failed:', error.message);
}

export async function insertChatMessage(
  sb: SbClient,
  msg: ChatMessage,
  senderUserId: string
): Promise<boolean> {
  if (isGuestAuthId(senderUserId)) return false;
  const { error } = await sb.from('chat_messages').insert({
    id: msg.id,
    room_id: msg.roomId,
    sender_participant_id: msg.senderId,
    sender_user_id: senderUserId,
    sender_name: msg.senderName,
    sender_role: msg.senderRole,
    content: msg.content,
    is_decision: msg.isDecision,
    created_at: new Date(msg.createdAt).toISOString(),
  });
  if (error) {
    console.error('[Supabase] insertChatMessage failed:', error.message);
    return false;
  }
  return true;
}

export async function toggleMessageDecision(
  sb: SbClient,
  messageId: string,
  roomId: string,
  isDecision: boolean
): Promise<boolean> {
  const { error } = await sb
    .from('chat_messages')
    .update({ is_decision: isDecision })
    .eq('id', messageId)
    .eq('room_id', roomId);
  if (error) {
    console.error('[Supabase] toggleMessageDecision failed:', error.message);
    return false;
  }
  return true;
}

export async function loadChatMessages(sb: SbClient, roomId: string): Promise<ChatMessage[]> {
  const { data, error } = await sb
    .from('chat_messages')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: true });
  if (error || !data) return [];

  return data.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    senderId: r.sender_participant_id,
    senderName: r.sender_name,
    senderRole: r.sender_role as Role,
    content: r.content,
    isDecision: r.is_decision,
    createdAt: new Date(r.created_at).getTime(),
  }));
}

export async function insertAuditLog(
  sb: SbClient,
  entry: AuditEntry,
  actorUserId?: string | null
): Promise<void> {
  const safeActorUserId = actorUserId && !isGuestAuthId(actorUserId) ? actorUserId : null;
  const { error } = await sb.from('audit_logs').insert({
    id: entry.id,
    room_id: entry.roomId,
    actor_user_id: safeActorUserId,
    actor_name: entry.actorName,
    action: entry.action,
    details: entry.details,
    created_at: new Date(entry.createdAt).toISOString(),
  });
  if (error) console.error('[Supabase] insertAuditLog failed:', error.message);
}

export async function loadAuditLogs(sb: SbClient, roomId: string): Promise<AuditEntry[]> {
  const { data, error } = await sb
    .from('audit_logs')
    .select('*')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(80);
  if (error || !data) return [];

  return data.map((r) => ({
    id: r.id,
    roomId: r.room_id,
    actorName: r.actor_name,
    action: r.action,
    details: r.details,
    createdAt: new Date(r.created_at).getTime(),
  }));
}

export async function getDbMetrics(sb: SbClient): Promise<{
  usersCount: number;
  activeRoomsCount: number;
  totalRoomsCount: number;
}> {
  const [{ count: usersCount }, { count: activeRoomsCount }, { count: totalRoomsCount }] =
    await Promise.all([
      sb.from('profiles').select('*', { count: 'exact', head: true }),
      sb.from('rooms').select('*', { count: 'exact', head: true }).eq('status', 'ACTIVE'),
      sb.from('rooms').select('*', { count: 'exact', head: true }),
    ]);

  return {
    usersCount: usersCount ?? 0,
    activeRoomsCount: activeRoomsCount ?? 0,
    totalRoomsCount: totalRoomsCount ?? 0,
  };
}

export async function listFilesForUser(sb: SbClient, authUserId: string) {
  const { data: myParts } = await sb
    .from('participants')
    .select('room_id')
    .eq('user_id', authUserId);
  const memberRoomIds = Array.from(new Set((myParts ?? []).map((p) => p.room_id)));

  let query = sb
    .from('rooms')
    .select('id, code, title, status, host_user_id, created_at, room_documents(updated_at)')
    .order('created_at', { ascending: false })
    .limit(40);

  if (memberRoomIds.length > 0) {
    query = query.or(`host_user_id.eq.${authUserId},id.in.(${memberRoomIds.join(',')})`);
  } else {
    query = query.eq('host_user_id', authUserId);
  }

  const { data, error } = await query;
  if (error || !data) return [];

  return data.map((r) => {
    const docRel = r.room_documents as unknown as
      | { updated_at: string }
      | Array<{ updated_at: string }>
      | null;
    const updatedStr = Array.isArray(docRel) ? docRel[0]?.updated_at : docRel?.updated_at;
    return {
      roomId: r.id,
      code: r.code,
      title: r.title,
      status: r.status as 'ACTIVE' | 'ENDED',
      isHost: r.host_user_id === authUserId,
      createdAt: new Date(r.created_at).getTime(),
      updatedAt: updatedStr ? new Date(updatedStr).getTime() : new Date(r.created_at).getTime(),
    };
  });
}

export async function listHistoryForUser(sb: SbClient, authUserId: string) {
  const { data: myParts } = await sb
    .from('participants')
    .select('room_id')
    .eq('user_id', authUserId);
  const memberRoomIds = Array.from(new Set((myParts ?? []).map((p) => p.room_id)));

  let query = sb
    .from('rooms')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(25);

  if (memberRoomIds.length > 0) {
    query = query.or(`host_user_id.eq.${authUserId},id.in.(${memberRoomIds.join(',')})`);
  } else {
    query = query.eq('host_user_id', authUserId);
  }

  const { data: rooms, error } = await query;
  if (error || !rooms) return [];

  const results = await Promise.all(
    rooms.map(async (r) => {
      const [{ data: msgs }, { data: logs }, { count: partCount }] = await Promise.all([
        sb
          .from('chat_messages')
          .select('*')
          .eq('room_id', r.id)
          .eq('is_decision', true)
          .order('created_at', { ascending: true }),
        sb
          .from('audit_logs')
          .select('*')
          .eq('room_id', r.id)
          .order('created_at', { ascending: false })
          .limit(20),
        sb.from('participants').select('*', { count: 'exact', head: true }).eq('room_id', r.id),
      ]);

      return {
        roomId: r.id,
        code: r.code,
        title: r.title,
        agenda: r.agenda,
        status: r.status as 'ACTIVE' | 'ENDED',
        isHost: r.host_user_id === authUserId,
        createdAt: new Date(r.created_at).getTime(),
        endedAt: r.ended_at ? new Date(r.ended_at).getTime() : null,
        participantCount: partCount ?? 0,
        decisions: (msgs ?? []).map((m) => ({
          id: m.id,
          roomId: m.room_id,
          senderId: m.sender_participant_id,
          senderName: m.sender_name,
          senderRole: m.sender_role as Role,
          content: m.content,
          isDecision: m.is_decision,
          createdAt: new Date(m.created_at).getTime(),
        })),
        auditLogs: (logs ?? []).map((l) => ({
          id: l.id,
          roomId: l.room_id,
          actorName: l.actor_name,
          action: l.action,
          details: l.details,
          createdAt: new Date(l.created_at).getTime(),
        })),
      };
    })
  );

  return results;
}

export async function isUserMemberOfRoom(
  sb: SbClient,
  roomId: string,
  authUserId: string
): Promise<boolean> {
  const { data: r } = await sb
    .from('rooms')
    .select('id')
    .eq('id', roomId)
    .eq('host_user_id', authUserId)
    .maybeSingle();
  if (r) return true;

  const { data: p } = await sb
    .from('participants')
    .select('id')
    .eq('room_id', roomId)
    .eq('user_id', authUserId)
    .maybeSingle();
  return Boolean(p);
}

export async function listPresetsForUser(sb: SbClient, authUserId: string) {
  const { data, error } = await sb
    .from('host_presets')
    .select('*')
    .eq('user_id', authUserId)
    .order('created_at', { ascending: false });
  if (error || !data) return [];

  return data.map((r) => ({
    id: r.id,
    authUserId: r.user_id,
    name: r.name,
    initialWorkspace: r.initial_workspace as 'slides' | 'doc',
    policies: r.policies_json as unknown as RoomPolicies,
    createdAt: new Date(r.created_at).getTime(),
  }));
}

export async function insertPreset(
  sb: SbClient,
  preset: {
    id: string;
    authUserId: string;
    name: string;
    initialWorkspace: 'slides' | 'doc';
    policies: RoomPolicies;
    createdAt: number;
  }
): Promise<void> {
  const { error } = await sb.from('host_presets').insert({
    id: preset.id,
    user_id: preset.authUserId,
    name: preset.name,
    initial_workspace: preset.initialWorkspace,
    policies_json: preset.policies as unknown as NonNullable<Json>,
    created_at: new Date(preset.createdAt).toISOString(),
  });
  if (error) throw new Error(error.message);
}

export async function deletePreset(sb: SbClient, id: string, authUserId: string): Promise<void> {
  const { error } = await sb
    .from('host_presets')
    .delete()
    .eq('id', id)
    .eq('user_id', authUserId);
  if (error) throw new Error(error.message);
}

export async function uploadRoomExportToStorage(
  sb: SbClient,
  roomId: string,
  fileName: string,
  contentType: string,
  buffer: Buffer
): Promise<string | null> {
  const objectPath = `${roomId}/${fileName}`;
  const { error } = await sb.storage.from('room-exports').upload(objectPath, buffer, {
    contentType,
    upsert: true,
  });
  if (error) {
    console.error('[Supabase Storage] Upload error:', error.message);
    return null;
  }
  return objectPath;
}

export async function downloadRoomExportFromStorage(
  sb: SbClient,
  roomId: string,
  fileName: string
): Promise<Buffer | null> {
  const objectPath = `${roomId}/${fileName}`;
  const { data, error } = await sb.storage.from('room-exports').download(objectPath);
  if (error || !data) return null;
  const ab = await data.arrayBuffer();
  return Buffer.from(ab);
}

export async function listContactsForUser(
  sb: SbClient,
  authUserId: string
): Promise<Array<{ email: string; name: string; color: string }>> {
  const [{ data: myParts }, { data: hosted }] = await Promise.all([
    sb.from('participants').select('room_id').eq('user_id', authUserId),
    sb.from('rooms').select('id').eq('host_user_id', authUserId),
  ]);
  const roomIds = Array.from(
    new Set([
      ...(myParts ?? []).map((p) => p.room_id),
      ...(hosted ?? []).map((r) => r.id),
    ])
  );
  if (roomIds.length === 0) return [];

  const { data, error } = await sb
    .from('participants')
    .select('email, name, color, user_id, joined_at')
    .in('room_id', roomIds)
    .neq('user_id', authUserId)
    .order('joined_at', { ascending: false })
    .limit(50);
  if (error || !data) return [];

  const seen = new Map<string, { email: string; name: string; color: string }>();
  for (const row of data) {
    const cleanEmail = row.email.trim().toLowerCase();
    if (!cleanEmail || seen.has(cleanEmail)) continue;
    seen.set(cleanEmail, {
      email: cleanEmail,
      name: row.name || cleanEmail,
      color: row.color || '#3f3f46',
    });
  }
  return Array.from(seen.values());
}
