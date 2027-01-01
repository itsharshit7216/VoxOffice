import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { WebSocket } from 'ws';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { env } from '../config/env.js';
import { publishRoomEvent, setRoomEventHandler } from '../config/redis.js';
import {
  signRoomSessionToken,
  verifyRoomSessionToken,
  verifySupabaseJwt,
} from '../middleware/auth.js';
import {
  consumeDistributedRateLimit,
  consumeRateLimitSlot,
} from '../middleware/rateLimit.js';
import {
  acquireDistributedLock,
  cacheDelete,
  cacheSetJson,
  releaseDistributedLock,
  roomCodeCacheKey,
  roomSnapshotCacheKey,
} from './redisCache.service.js';
import {
  type DbMeetingFileRecord,
  deleteMeetingFileById,
  deleteParticipant,
  getRoomByCode,
  getRoomById,
  getRoomPasscodeHash,
  insertAuditLog,
  insertChatMessage,
  insertRoom,
  loadAuditLogs,
  loadChatMessages,
  loadMeetingFiles,
  loadParticipantsForRoom,
  loadYjsSnapshot,
  saveYjsSnapshot,
  type SbClient,
  toggleMessageDecision,
  updateRoomGovernance,
  uploadRoomExportToStorage,
  upsertMeetingFile,
  upsertParticipant,
} from '../repositories/supabase.repository.js';
import { exportDocxBuffer, exportPptxBuffer } from './office.service.js';
import { revertYDocToSnapshot } from './yjsRevert.service.js';
import { createUserSupabaseClient, supabaseAdmin } from '../config/supabase.js';
import { seedBlankWorkspace } from './templates.service.js';
import type {
  AuditEntry,
  AuthTokenPayload,
  ChatMessage,
  CommitHistoryMeta,
  FileControllerInfo,
  MeetingFileMeta,
  Participant,
  PendingFileChangeMeta,
  PresenterState,
  Role,
  RoomPolicies,
  RoomSnapshot,
  SessionTokenPayload,
  SharedFileEditSettings,
  WaitingUser,
  WorkspaceTab,
} from '../types/index.js';

interface PendingFileChangeRecord extends PendingFileChangeMeta {
  updateBytes: Uint8Array;
}

interface CommitHistoryRecord extends CommitHistoryMeta {
  prevStateBytes: Uint8Array;
}

const DEFAULT_SHARE_SETTINGS: SharedFileEditSettings = {
  editMode: 'all',
  allowedEditorIds: [],
  requireApproval: true,
  autoApprovedEditorIds: [],
};

const MAX_COMMIT_HISTORY = 20;

export function getFileController(
  presenter: PresenterState,
  workspace: WorkspaceTab
): FileControllerInfo | null {
  const mapped = presenter.fileControllers?.[workspace];
  if (mapped && (mapped.controllerId || mapped.controllerAuthUserId)) {
    return mapped;
  }
  if (
    !presenter.fileControllers &&
    (presenter.controllerId || presenter.controllerAuthUserId) &&
    presenter.activeWorkspace === workspace
  ) {
    return {
      controllerId: presenter.controllerId || '',
      controllerAuthUserId: presenter.controllerAuthUserId || '',
      controllerName: presenter.controllerName || 'Controller',
    };
  }
  return null;
}

export function releaseFileController(
  presenter: PresenterState,
  workspace: WorkspaceTab
): void {
  const nextControllers = { ...(presenter.fileControllers ?? {}) };
  if (!presenter.fileControllers) {
    const legacy = getFileController(presenter, presenter.activeWorkspace);
    if (legacy) nextControllers[presenter.activeWorkspace] = legacy;
  }
  delete nextControllers[workspace];
  presenter.fileControllers = nextControllers;

  if (presenter.activeWorkspace === workspace) {
    presenter.isSharing = false;
    delete presenter.controllerId;
    delete presenter.controllerAuthUserId;
    delete presenter.controllerName;
  }
}

export function getFileShareSettings(
  presenter: PresenterState,
  workspace: WorkspaceTab
): SharedFileEditSettings {
  const mapped = presenter.fileShareSettings?.[workspace];
  if (mapped) return mapped;
  if (presenter.activeWorkspace === workspace && presenter.shareSettings) {
    return presenter.shareSettings;
  }
  return {
    ...DEFAULT_SHARE_SETTINGS,
    allowedEditorIds: [],
    autoApprovedEditorIds: [],
  };
}

export function isFileController(
  room: Pick<RoomRuntime, 'presenter'>,
  p: Pick<Participant, 'id' | 'authUserId'>,
  workspace?: WorkspaceTab
): boolean {
  if (!workspace) {
    return (
      isFileController(room, p, 'doc') || isFileController(room, p, 'slides')
    );
  }
  const assigned = getFileController(room.presenter, workspace);
  if (assigned) {
    return (
      (Boolean(assigned.controllerId) && p.id === assigned.controllerId) ||
      (Boolean(assigned.controllerAuthUserId) &&
        Boolean(p.authUserId) &&
        p.authUserId === assigned.controllerAuthUserId)
    );
  }
  if (
    !room.presenter.fileControllers &&
    !room.presenter.controllerId &&
    !room.presenter.controllerAuthUserId &&
    room.presenter.isSharing &&
    room.presenter.activeWorkspace === workspace
  ) {
    return p.id === room.presenter.presenterId;
  }
  return false;
}

function getCurrentCommitVersion(room: RoomRuntime, workspace: WorkspaceTab): number {
  return workspace === 'doc'
    ? (room.presenter.docCommitVersion ?? 0)
    : (room.presenter.slidesCommitVersion ?? 0);
}

function bumpCommitVersion(room: RoomRuntime, workspace: WorkspaceTab): number {
  if (workspace === 'doc') {
    const next = (room.presenter.docCommitVersion ?? 0) + 1;
    room.presenter.docCommitVersion = next;
    return next;
  }
  const next = (room.presenter.slidesCommitVersion ?? 0) + 1;
  room.presenter.slidesCommitVersion = next;
  return next;
}

function findControllerConnection(
  room: RoomRuntime,
  workspace: WorkspaceTab
): ActiveConnection | null {
  for (const [uid, conn] of room.connections.entries()) {
    const p = room.participants.get(uid);
    if (p && isFileController(room, p, workspace)) {
      return conn;
    }
  }
  return null;
}

function isAutoApprovedEditor(
  settings: SharedFileEditSettings,
  p: Pick<Participant, 'id' | 'authUserId'>
): boolean {
  const list = settings.autoApprovedEditorIds;
  if (!list || list.length === 0) return false;
  return list.includes(p.id) || (Boolean(p.authUserId) && list.includes(p.authUserId));
}

const MAX_PENDING_FILE_CHANGES = 30;
const MAX_PENDING_CHANGE_BYTES = 512 * 1024;

export const CH_DOC_SYNC = 0x00;
export const CH_DOC_AWARENESS = 0x01;
export const CH_SLIDES_SYNC = 0x02;
export const CH_SLIDES_AWARENESS = 0x03;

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

export interface ActiveConnection {
  ws: WebSocket;
  userId: string;
  docAwarenessIds: Set<number>;
  slidesAwarenessIds: Set<number>;
}

export interface WaitingConnection {
  ws: WebSocket;
  waitId: string;
  authUserId: string;
  email: string;
  name: string;
}

export interface RoomRuntime {
  id: string;
  code: string;
  title: string;
  agenda: string;
  hasPasscode: boolean;
  hostId: string;
  hostAuthUserId: string;
  status: 'ACTIVE' | 'ENDED';
  createdAt: number;
  endedAt: number | null;
  policies: RoomPolicies;
  presenter: PresenterState;
  participants: Map<string, Participant>;
  waitingRoom: Map<string, WaitingUser>;
  waitingSockets: Map<string, WaitingConnection>;
  connections: Map<string, ActiveConnection>;
  remoteOnline: Map<string, number>;
  remotePresenceTs: Map<string, number>;
  pendingDisconnectTimers: Map<string, NodeJS.Timeout>;
  participantsSyncedAt: number;
  chat: ChatMessage[];
  auditLogs: AuditEntry[];
  pendingFileChanges: Map<string, PendingFileChangeRecord>;
  commitHistory: CommitHistoryRecord[];
  files: Map<string, DbMeetingFileRecord>;
  docYdoc: Y.Doc;
  slidesYdoc: Y.Doc;
  docAwareness: awarenessProtocol.Awareness;
  slidesAwareness: awarenessProtocol.Awareness;
  saveTimer: NodeJS.Timeout | null;
  saveInFlight?: Promise<void> | null;
  saveDirty?: boolean;
  saveRetryCount?: number;
  dirtyFileIds?: Set<string>;
  pendingWrites?: Set<Promise<unknown>>;
  emptySince: number | null;
  emptyCloseTimer: NodeJS.Timeout | null;
  durationCloseTimer: NodeJS.Timeout | null;
  lastMemberToken: string;
  memberTokens: Map<string, string>;
}

export const EMPTY_ROOM_TIMEOUT_MS = env.EMPTY_ROOM_TIMEOUT_MS;
export const MAX_ROOM_PARTICIPANTS = env.MAX_ROOM_PARTICIPANTS;
export const REMOTE_PRESENCE_TTL_MS = 90_000;
const DISCONNECT_GRACE_MS = 10_000;
const PARTICIPANTS_SYNC_THROTTLE_MS = 1_500;
const VALID_ROLES = new Set<Role>(['HOST', 'CO_HOST', 'PRESENTER', 'EDITOR', 'VIEWER']);

const activeRooms = new Map<string, RoomRuntime>();

function pruneStaleRemoteOnline(room: RoomRuntime, now = Date.now()): void {
  if (!room.remoteOnline) return;
  for (const [uid, seenAt] of room.remoteOnline.entries()) {
    if (seenAt <= now - REMOTE_PRESENCE_TTL_MS) {
      room.remoteOnline.delete(uid);
      const p = room.participants.get(uid);
      if (p) p.online = Boolean(room.connections?.has(uid));
    }
  }
}

export function isParticipantOnline(
  room: Pick<RoomRuntime, 'connections' | 'remoteOnline'> & {
    pendingDisconnectTimers?: Map<string, NodeJS.Timeout>;
  },
  userId: string,
  now = Date.now()
): boolean {
  if (room.connections?.has(userId)) return true;
  if (room.pendingDisconnectTimers?.has(userId)) return true;
  const seenAt = room.remoteOnline?.get(userId);
  return typeof seenAt === 'number' && seenAt > now - REMOTE_PRESENCE_TTL_MS;
}

function clearPendingDisconnect(room: RoomRuntime, userId: string): void {
  const existingTimer = room.pendingDisconnectTimers?.get(userId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    room.pendingDisconnectTimers.delete(userId);
  }
}

function hasAnyConnectedParticipant(room: RoomRuntime): boolean {
  if (room.connections.size > 0) return true;
  pruneStaleRemoteOnline(room);
  return room.remoteOnline.size > 0;
}

export interface GuestRoomInfo {
  code: string;
  title: string;
  agenda: string;
  status: 'ACTIVE' | 'ENDED';
  hasPasscode: boolean;
  waitingRoomEnabled: boolean;
  isLocked: boolean;
  isFull: boolean;
}

export function isGuestAuthId(authUserId: string | null | undefined): boolean {
  return typeof authUserId === 'string' && authUserId.startsWith('guest:');
}

export function isGuestParticipant(
  p: Pick<Participant, 'isGuest' | 'authUserId'> | null | undefined
): boolean {
  return Boolean(p?.isGuest) || isGuestAuthId(p?.authUserId);
}

function sanitizeRemoteParticipant(roomId: string, raw: unknown): Participant | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim().slice(0, 128) : '';
  const authUserId = typeof obj.authUserId === 'string' ? obj.authUserId.trim().slice(0, 128) : '';
  if (!id || !authUserId) return null;
  const rawRole = String(obj.role ?? 'EDITOR') as Role;
  const role: Role = VALID_ROLES.has(rawRole) ? rawRole : 'EDITOR';
  const isGuest = Boolean(obj.isGuest) || isGuestAuthId(authUserId);
  return {
    id,
    authUserId,
    roomId,
    email: isGuest ? '' : typeof obj.email === 'string' ? obj.email.slice(0, 200) : '',
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 80) : 'Participant',
    color: typeof obj.color === 'string' && obj.color.trim() ? obj.color.trim().slice(0, 24) : COLLAB_COLORS[0],
    role: isGuest && (role === 'HOST' || role === 'CO_HOST') ? 'EDITOR' : role,
    canSpeak: Boolean(obj.canSpeak),
    forceMuted: Boolean(obj.forceMuted),
    isMuted: obj.isMuted !== undefined ? Boolean(obj.isMuted) : true,
    isVideoOn: Boolean(obj.isVideoOn),
    isSpeaking: Boolean(obj.isSpeaking),
    audioLevel: Number.isFinite(Number(obj.audioLevel)) ? Number(obj.audioLevel) : 0,
    handRaised: Boolean(obj.handRaised),
    handRaisedAt: typeof obj.handRaisedAt === 'number' ? obj.handRaisedAt : null,
    canEditDoc: Boolean(obj.canEditDoc),
    canEditSlide: Boolean(obj.canEditSlide),
    online: true,
    joinedAt: typeof obj.joinedAt === 'number' ? obj.joinedAt : Date.now(),
    ...(isGuest ? { isGuest: true } : {}),
  };
}

export function mergeRoomParticipantsFromDb(
  room: Pick<RoomRuntime, 'participants' | 'connections' | 'remoteOnline'>,
  dbParticipants: Participant[],
  now = Date.now()
): boolean {
  let changed = false;
  for (const dbP of dbParticipants) {
    const existing = room.participants.get(dbP.id);
    if (!existing) {
      room.participants.set(dbP.id, {
        ...dbP,
        online: isParticipantOnline(room, dbP.id, now),
      });
      changed = true;
      continue;
    }

    const nextOnline = isParticipantOnline(room, dbP.id, now);
    if (
      existing.name !== dbP.name ||
      existing.email !== dbP.email ||
      existing.color !== dbP.color ||
      existing.role !== dbP.role ||
      existing.canSpeak !== dbP.canSpeak ||
      existing.forceMuted !== dbP.forceMuted ||
      existing.canEditDoc !== dbP.canEditDoc ||
      existing.canEditSlide !== dbP.canEditSlide ||
      existing.online !== nextOnline
    ) {
      existing.name = dbP.name;
      existing.email = dbP.email;
      existing.color = dbP.color;
      existing.role = dbP.role;
      existing.canSpeak = dbP.canSpeak;
      existing.forceMuted = dbP.forceMuted;
      existing.canEditDoc = dbP.canEditDoc;
      existing.canEditSlide = dbP.canEditSlide;
      existing.online = nextOnline;
      changed = true;
    }
  }
  return changed;
}

export async function syncRoomParticipantsFromDb(
  room: RoomRuntime,
  sbOverride?: SbClient | null,
  options?: { force?: boolean }
): Promise<boolean> {
  const now = Date.now();
  if (!options?.force && now - room.participantsSyncedAt < PARTICIPANTS_SYNC_THROTTLE_MS) {
    return false;
  }
  const sb = sbOverride ?? getPersistenceClient(room);
  if (!sb) return false;
  room.participantsSyncedAt = now;
  const dbList = await loadParticipantsForRoom(sb, room.id);
  if (dbList.length === 0) return false;
  return mergeRoomParticipantsFromDb(room, dbList, now);
}

export function applyRemotePresenceEvent(
  room: Pick<RoomRuntime, 'id' | 'participants' | 'connections' | 'remoteOnline'> & {
    remotePresenceTs?: Map<string, number>;
    pendingDisconnectTimers?: Map<string, NodeJS.Timeout>;
  },
  event: Record<string, unknown>,
  now = Date.now()
): { changed: boolean; needsDbSync: boolean } {
  const userId = typeof event.userId === 'string' ? event.userId.trim() : '';
  if (!userId) return { changed: false, needsDbSync: false };

  const online = Boolean(event.online);
  const eventTs =
    typeof event.ts === 'number' && Number.isFinite(event.ts) ? event.ts : now;
  const lastRemoteTs = room.remotePresenceTs?.get(userId);
  let changed = false;
  let needsDbSync = false;

  if (online) {
    const wasOnline = isParticipantOnline(room, userId, now);
    room.remoteOnline.set(userId, now);
    if (room.remotePresenceTs) {
      room.remotePresenceTs.set(userId, Math.max(lastRemoteTs ?? 0, eventTs));
    }
    const existing = room.participants.get(userId);
    if (!existing) {
      const sanitized = sanitizeRemoteParticipant(room.id, event.participant);
      if (sanitized) {
        room.participants.set(sanitized.id, sanitized);
        changed = true;
      } else {
        needsDbSync = true;
      }
    } else if (!existing.online || !wasOnline) {
      existing.online = true;
      changed = true;
    }
    return { changed, needsDbSync };
  }

  // Ignore stale offline events from an older socket on another instance.
  if (room.connections?.has(userId)) {
    return { changed: false, needsDbSync: false };
  }
  if (lastRemoteTs !== undefined && eventTs < lastRemoteTs) {
    return { changed: false, needsDbSync: false };
  }

  room.remoteOnline.delete(userId);
  room.remotePresenceTs?.delete(userId);
  const existing = room.participants.get(userId);
  if (existing) {
    const nextOnline = isParticipantOnline(room, userId, now);
    if (existing.online !== nextOnline) {
      existing.online = nextOnline;
      if (!nextOnline) {
        existing.isSpeaking = false;
        existing.audioLevel = 0;
        existing.isMuted = true;
        existing.isVideoOn = false;
        existing.handRaised = false;
        existing.handRaisedAt = null;
      }
      changed = true;
    }
  }
  return { changed, needsDbSync: false };
}

function publishPresenceState(room: RoomRuntime, participant: Participant, online: boolean): void {
  void publishRoomEvent(room.id, {
    eventType: 'PARTICIPANT_PRESENCE',
    userId: participant.id,
    online,
    ts: Date.now(),
    ...(online ? { participant: { ...participant, online: true } } : {}),
  });
}

export function markParticipantOffline(
  room: Pick<RoomRuntime, 'participants' | 'connections' | 'remoteOnline'>,
  userId: string,
  options?: { clearRemote?: boolean }
): Participant | null {
  room.connections?.delete(userId);
  if (options?.clearRemote) {
    room.remoteOnline?.delete(userId);
  }
  const current = room.participants.get(userId);
  if (!current) return null;
  const stillOnline = options?.clearRemote ? false : isParticipantOnline(room, userId);
  current.online = stillOnline;
  if (!stillOnline) {
    current.isSpeaking = false;
    current.audioLevel = 0;
    current.isMuted = true;
    current.isVideoOn = false;
    current.handRaised = false;
    current.handRaisedAt = null;
  }
  return current;
}

function disconnectParticipant(
  room: RoomRuntime,
  userId: string,
  expectedConn?: ActiveConnection,
  options?: { explicitLeave?: boolean }
): void {
  clearPendingDisconnect(room, userId);
  const activeConn = room.connections.get(userId);
  if (expectedConn && activeConn && activeConn !== expectedConn) return;
  if (activeConn && !options?.explicitLeave && expectedConn && activeConn !== expectedConn) return;
  if (room.connections.has(userId) && !options?.explicitLeave) return;

  const conn = activeConn ?? expectedConn;
  const current = markParticipantOffline(room, userId, {
    clearRemote: Boolean(options?.explicitLeave),
  });
  if (options?.explicitLeave) {
    room.remotePresenceTs?.delete(userId);
  }
  if (conn && conn.docAwarenessIds.size > 0) {
    awarenessProtocol.removeAwarenessStates(
      room.docAwareness,
      Array.from(conn.docAwarenessIds),
      null
    );
  }
  if (conn && conn.slidesAwarenessIds.size > 0) {
    awarenessProtocol.removeAwarenessStates(
      room.slidesAwareness,
      Array.from(conn.slidesAwarenessIds),
      null
    );
  }
  if (current) {
    publishPresenceState(room, current, false);
  }
  for (const other of room.connections.values()) {
    sendJson(other.ws, { type: 'PEER_LEFT', userId });
  }
  broadcastRoomSnapshot(room);
  if (room.status === 'ACTIVE' && !hasAnyConnectedParticipant(room)) {
    scheduleEmptyRoomClose(room);
  }
}

// Periodically renew presence heartbeats so remote instances do not expire active peers after 45s.
const remotePresenceHeartbeat = setInterval(() => {
  for (const room of activeRooms.values()) {
    if (room.status !== 'ACTIVE' || room.connections.size === 0) continue;
    for (const uid of room.connections.keys()) {
      const p = room.participants.get(uid);
      if (p) publishPresenceState(room, p, true);
    }
  }
}, 20_000);
remotePresenceHeartbeat.unref?.();

setRoomEventHandler((roomId, event) => {
  const room = activeRooms.get(roomId);
  if (!room) return;
  const kind = String(event.eventType ?? '');

  if (kind === 'BROADCAST_JSON') {
    const payload = event.payload as Record<string, unknown> | undefined;
    if (!payload) return;
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, payload);
    }
    return;
  }

  if (kind === 'PARTICIPANT_PRESENCE') {
    const { changed, needsDbSync } = applyRemotePresenceEvent(room, event);
    if (needsDbSync) {
      void syncRoomParticipantsFromDb(room, undefined, { force: true }).then((dbChanged) => {
        if (dbChanged || changed) {
          broadcastRoomSnapshot(room);
        }
      });
      return;
    }
    if (changed) {
      clearEmptyRoomCloseTimer(room);
      broadcastRoomSnapshot(room);
    }
    return;
  }

  if (kind === 'PRESENCE_PING') {
    for (const uid of room.connections.keys()) {
      const p = room.participants.get(uid);
      if (p) publishPresenceState(room, p, true);
    }
    return;
  }

  if (kind === 'PARTICIPANTS_SYNC_REQUEST') {
    void syncRoomParticipantsFromDb(room, undefined, { force: true }).then((dbChanged) => {
      if (dbChanged) {
        broadcastRoomSnapshot(room);
      }
    });
    return;
  }

  if (kind === 'DOC_YJS_UPDATE') {
    const updateBase64 = typeof event.updateBase64 === 'string' ? event.updateBase64 : '';
    if (!updateBase64) return;
    try {
      const updateBytes = new Uint8Array(Buffer.from(updateBase64, 'base64'));
      if (updateBytes.byteLength > 0 && updateBytes.byteLength <= env.MAX_YJS_DOC_BYTES) {
        Y.applyUpdate(room.docYdoc, updateBytes, 'redis-sync');
      }
    } catch {
      // ignore malformed cross-instance Yjs update frame
    }
    return;
  }

  if (kind === 'SLIDES_YJS_UPDATE') {
    const updateBase64 = typeof event.updateBase64 === 'string' ? event.updateBase64 : '';
    if (!updateBase64) return;
    try {
      const updateBytes = new Uint8Array(Buffer.from(updateBase64, 'base64'));
      if (updateBytes.byteLength > 0 && updateBytes.byteLength <= env.MAX_YJS_DOC_BYTES) {
        Y.applyUpdate(room.slidesYdoc, updateBytes, 'redis-sync');
      }
    } catch {
      // ignore malformed cross-instance Yjs update frame
    }
    return;
  }

  if (kind === 'MEETING_FILES_UPDATED') {
    const sb = getPersistenceClient(room);
    if (!sb) return;
    void loadMeetingFiles(sb, room.id).then((rows) => {
      if (!room.files) room.files = new Map();
      for (const r of rows) {
        room.files.set(r.id, r);
      }
      broadcastRoomSnapshot(room);
    });
    return;
  }

  if (kind === 'PARTICIPANT_REMOVED') {
    const userId = typeof event.userId === 'string' ? event.userId.trim() : '';
    if (!userId) return;
    const reason =
      typeof event.reason === 'string' && event.reason.trim()
        ? event.reason.trim()
        : 'Removed from meeting by host.';
    room.remoteOnline.delete(userId);
    const localConn = room.connections.get(userId);
    if (localConn) {
      sendJson(localConn.ws, { type: 'KICKED', reason });
      localConn.ws.close(4003, 'Removed by host');
      room.connections.delete(userId);
    }
    const deleted = room.participants.delete(userId);
    if (deleted || localConn) {
      broadcastRoomSnapshot(room);
      if (room.status === 'ACTIVE' && !hasAnyConnectedParticipant(room)) {
        scheduleEmptyRoomClose(room);
      }
    }
  }
});

export function trackRoomWrite<T>(room: RoomRuntime, writePromise: Promise<T>): Promise<T> {
  if (!room.pendingWrites) room.pendingWrites = new Set();
  const tracked = writePromise.finally(() => {
    room.pendingWrites?.delete(tracked);
  });
  room.pendingWrites.add(tracked);
  return tracked;
}

export async function flushAllRoomsOnShutdown(): Promise<void> {
  const saves: Promise<void>[] = [];
  for (const room of activeRooms.values()) {
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    if (room.status === 'ACTIVE') {
      saves.push(flushRoomYDocs(room).catch(() => {}));
    }
    if (room.pendingWrites && room.pendingWrites.size > 0) {
      saves.push(
        Promise.allSettled(Array.from(room.pendingWrites)).then(() => undefined)
      );
    }
  }
  await Promise.all(saves);
}

function tokenExpiresAtMs(token: string): number {
  try {
    const decoded = jwt.decode(token) as { exp?: number } | null;
    return typeof decoded?.exp === 'number' ? decoded.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function pickFreshestGovernanceToken(room: RoomRuntime): string {
  const now = Date.now();
  let bestToken = '';
  let bestExp = -1;

  for (const p of room.participants.values()) {
    if (p.role !== 'HOST' && p.role !== 'CO_HOST') continue;
    const tok = room.memberTokens.get(p.id);
    if (!tok) continue;
    const exp = tokenExpiresAtMs(tok);
    if (exp > now && exp > bestExp) {
      bestExp = exp;
      bestToken = tok;
    } else if (!bestToken) {
      bestToken = tok;
    }
  }

  return bestToken || room.memberTokens.get(room.hostId) || room.lastMemberToken;
}

export function getPersistenceClient(
  room: RoomRuntime,
  preferredTokenOrParticipantId?: string
): SbClient | null {
  if (supabaseAdmin) return supabaseAdmin;
  let token = '';
  if (preferredTokenOrParticipantId) {
    if (preferredTokenOrParticipantId.includes('.')) {
      token = preferredTokenOrParticipantId;
    } else {
      token = room.memberTokens.get(preferredTokenOrParticipantId) || '';
    }
  }
  if (!token) {
    token = pickFreshestGovernanceToken(room);
  }
  if (!token) return null;
  return createUserSupabaseClient(token);
}

function clearEmptyRoomCloseTimer(room: RoomRuntime): void {
  room.emptySince = null;
  if (room.emptyCloseTimer) {
    clearTimeout(room.emptyCloseTimer);
    room.emptyCloseTimer = null;
  }
}

function clearDurationEndTimer(room: RoomRuntime): void {
  if (room.durationCloseTimer) {
    clearTimeout(room.durationCloseTimer);
    room.durationCloseTimer = null;
  }
}

function scheduleDurationEndTimer(room: RoomRuntime): void {
  clearDurationEndTimer(room);
  const scheduledEndAt = room.policies.scheduledEndAt;
  if (room.status === 'ENDED' || typeof scheduledEndAt !== 'number' || scheduledEndAt <= 0) {
    return;
  }
  const remainingMs = scheduledEndAt - Date.now();
  if (remainingMs <= 0) {
    void finalizeMeetingRoom(room, {
      actorName: 'System',
      actorUserId: room.hostAuthUserId,
      auditAction: 'DURATION_ENDED',
      auditDetails: 'Meeting ended at scheduled host time limit',
      waitingReason: 'Meeting reached the scheduled end time.',
      evictFromMemory: true,
    });
    return;
  }
  room.durationCloseTimer = setTimeout(() => {
    room.durationCloseTimer = null;
    void finalizeMeetingRoom(room, {
      actorName: 'System',
      actorUserId: room.hostAuthUserId,
      auditAction: 'DURATION_ENDED',
      auditDetails: 'Meeting ended at scheduled host time limit',
      waitingReason: 'Meeting reached the scheduled end time.',
      evictFromMemory: true,
    });
  }, remainingMs);
  room.durationCloseTimer.unref?.();
}

function scheduleEmptyRoomClose(
  room: RoomRuntime,
  timeoutMs = EMPTY_ROOM_TIMEOUT_MS
): void {
  if (room.status === 'ENDED') return;
  if (hasAnyConnectedParticipant(room)) {
    clearEmptyRoomCloseTimer(room);
    return;
  }
  if (room.emptyCloseTimer) return;
  if (room.emptySince === null) {
    room.emptySince = Date.now();
  }
  const remainingMs = Math.max(0, room.emptySince + timeoutMs - Date.now());
  room.emptyCloseTimer = setTimeout(() => {
    room.emptyCloseTimer = null;
    void closeEmptyRoomIfIdle(room);
  }, remainingMs);
  room.emptyCloseTimer.unref?.();
}

export function getLiveServerTelemetry(): {
  activeMemoryRooms: number;
  connectedWebSockets: number;
} {
  let connectedWebSockets = 0;
  for (const room of activeRooms.values()) {
    connectedWebSockets += room.connections.size + room.waitingSockets.size;
  }
  return {
    activeMemoryRooms: activeRooms.size,
    connectedWebSockets,
  };
}

const PBKDF2_ITERATIONS = 120_000;

function timingSafeHexEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a.toLowerCase(), 'utf8');
  const bb = Buffer.from(b.toLowerCase(), 'utf8');
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(passcode.trim(), salt, PBKDF2_ITERATIONS, 32, 'sha256');
  return `pbkdf2$${PBKDF2_ITERATIONS}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

function verifyPasscodeHash(passcode: string, storedHash: string): boolean {
  if (!passcode || !storedHash) return false;
  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 500_000) {
      return false;
    }
    const candidate = crypto
      .pbkdf2Sync(passcode.trim(), Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256')
      .toString('hex');
    return timingSafeHexEqual(candidate, expectedHex);
  }
  // Legacy unsalted SHA-256 fallback (constant-time comparison)
  if (/^[0-9a-f]{64}$/i.test(storedHash)) {
    const digest = crypto.createHash('sha256').update(passcode.trim()).digest('hex');
    return timingSafeHexEqual(digest, storedHash);
  }
  return false;
}

function generateRoomCode(): string {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '23456789';
  let prefix = '';
  let suffix = '';
  for (let i = 0; i < 4; i += 1) {
    prefix += letters[crypto.randomInt(0, letters.length)];
    suffix += digits[crypto.randomInt(0, digits.length)];
  }
  return `${prefix}-${suffix}`;
}

export function signSessionToken(
  payload: SessionTokenPayload,
  expiresIn: '24h' | '12h' | '1h' = '24h'
): string {
  return signRoomSessionToken(payload as unknown as Record<string, unknown>, expiresIn);
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  return verifyRoomSessionToken<SessionTokenPayload>(token);
}

export function isHostOrCoHost(role: Role): boolean {
  return role === 'HOST' || role === 'CO_HOST';
}

export function effectiveCanUseTools(room: RoomRuntime, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (isHostOrCoHost(p.role)) return true;
  const overrides = room.policies.toolsPermissionOverrides;
  if (overrides) {
    if (p.authUserId && typeof overrides[p.authUserId] === 'boolean') {
      return overrides[p.authUserId];
    }
    if (typeof overrides[p.id] === 'boolean') {
      return overrides[p.id];
    }
  }
  return room.policies.allowParticipantTools !== false;
}

function getActiveShareSettings(
  room: RoomRuntime,
  workspace: WorkspaceTab
): SharedFileEditSettings | null {
  const isActivelyShared =
    Boolean(room.presenter.isSharing) && room.presenter.activeWorkspace === workspace;
  const hasController = getFileController(room.presenter, workspace) !== null;
  if (!isActivelyShared && !hasController) {
    return null;
  }
  return getFileShareSettings(room.presenter, workspace);
}

function sanitizeShareSettings(raw: unknown): SharedFileEditSettings {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SHARE_SETTINGS, allowedEditorIds: [], autoApprovedEditorIds: [] };
  }
  const obj = raw as Record<string, unknown>;
  const editMode = obj.editMode === 'selected' ? 'selected' : 'all';
  const sanitizeIdList = (input: unknown): string[] =>
    Array.isArray(input)
      ? Array.from(
          new Set(
            input
              .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
              .map((v) => v.trim().slice(0, 128))
          )
        ).slice(0, 200)
      : [];
  const allowedEditorIds = sanitizeIdList(obj.allowedEditorIds);
  const autoApprovedEditorIds = sanitizeIdList(obj.autoApprovedEditorIds);
  const requireApproval = Boolean(obj.requireApproval);
  return { editMode, allowedEditorIds, requireApproval, autoApprovedEditorIds };
}

function isAllowedSharedFileEditor(
  room: RoomRuntime,
  p: Participant,
  workspace: WorkspaceTab
): boolean {
  if (room.status === 'ENDED') return false;
  if (isFileController(room, p, workspace)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (workspace === 'doc' && room.policies.docLocked && !isHostOrCoHost(p.role)) return false;
  if (
    workspace === 'slides' &&
    room.policies.slidesLocked &&
    !isHostOrCoHost(p.role) &&
    p.role !== 'PRESENTER'
  ) {
    return false;
  }
  const settings = getActiveShareSettings(room, workspace);
  if (!settings) return false;
  if (settings.editMode === 'all') return true;
  return (
    settings.allowedEditorIds.includes(p.id) ||
    (Boolean(p.authUserId) && settings.allowedEditorIds.includes(p.authUserId))
  );
}

function canProposeFileChange(
  room: RoomRuntime,
  p: Participant,
  workspace: WorkspaceTab
): boolean {
  const settings = getActiveShareSettings(room, workspace);
  if (!settings || !settings.requireApproval) return false;
  if (isFileController(room, p, workspace)) return false;
  if (isAutoApprovedEditor(settings, p)) return false;
  return isAllowedSharedFileEditor(room, p, workspace);
}

export function effectiveCanEditDoc(room: RoomRuntime, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (isFileController(room, p, 'doc')) return true;
  const settings = getActiveShareSettings(room, 'doc');
  if (settings) {
    if (!isAllowedSharedFileEditor(room, p, 'doc')) return false;
    return !settings.requireApproval || isAutoApprovedEditor(settings, p);
  }
  if (isHostOrCoHost(p.role)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (room.policies.docLocked) return false;
  return p.canEditDoc;
}

export function effectiveCanEditSlides(room: RoomRuntime, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (isFileController(room, p, 'slides')) return true;
  const settings = getActiveShareSettings(room, 'slides');
  if (settings) {
    if (!isAllowedSharedFileEditor(room, p, 'slides')) return false;
    return !settings.requireApproval || isAutoApprovedEditor(settings, p);
  }
  if (isHostOrCoHost(p.role)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (p.role === 'PRESENTER') return p.canEditSlide;
  if (room.policies.slidesLocked) return false;
  return p.canEditSlide;
}

export function effectiveCanSpeak(room: RoomRuntime, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (p.forceMuted) return false;
  if (isHostOrCoHost(p.role) || p.role === 'PRESENTER') return true;
  if (room.policies.allowSelfUnmute) return true;
  return p.canSpeak;
}

function scheduleRoomSave(room: RoomRuntime, delayMs = 1500): void {
  room.saveDirty = true;
  if (room.saveTimer) return;
  room.saveTimer = setTimeout(() => {
    room.saveTimer = null;
    void flushRoomYDocs(room);
  }, delayMs);
}

function getActiveFileId(room: RoomRuntime, workspace: WorkspaceTab): string | undefined {
  return workspace === 'doc' ? room.presenter.activeDocFileId : room.presenter.activeSlidesFileId;
}

function setActiveFileId(room: RoomRuntime, workspace: WorkspaceTab, fileId: string): void {
  if (workspace === 'doc') room.presenter.activeDocFileId = fileId;
  else room.presenter.activeSlidesFileId = fileId;
}

function stripFileExtension(fileName: string): string {
  const cleaned = fileName.trim().replace(/\.(docx|pptx)$/i, '').trim();
  return (cleaned || 'Imported File').slice(0, 100);
}

function createBlankFileState(workspace: WorkspaceTab, title: string): Uint8Array {
  const tempDoc = new Y.Doc();
  const tempOther = new Y.Doc();
  try {
    if (workspace === 'doc') {
      seedBlankWorkspace(tempDoc, tempOther, title);
      return Y.encodeStateAsUpdate(tempDoc);
    }
    seedBlankWorkspace(tempOther, tempDoc, title);
    return Y.encodeStateAsUpdate(tempDoc);
  } finally {
    tempDoc.destroy();
    tempOther.destroy();
  }
}

function toMeetingFileMeta(file: DbMeetingFileRecord): MeetingFileMeta {
  const { stateBytes: _omit, ...meta } = file;
  return meta;
}

function ensureDefaultMeetingFiles(room: RoomRuntime): DbMeetingFileRecord[] {
  if (!room.files) room.files = new Map();
  const created: DbMeetingFileRecord[] = [];
  const host = room.participants.get(room.hostId);
  const ownerName = host?.name || 'Host';
  const now = Date.now();

  const ensureOne = (workspace: WorkspaceTab, defaultTitle: string, doc: Y.Doc) => {
    const existingId = getActiveFileId(room, workspace);
    if (existingId && room.files.has(existingId)) return;
    const byWs = Array.from(room.files.values()).find((f) => f.workspace === workspace);
    if (byWs) {
      setActiveFileId(room, workspace, byWs.id);
      return;
    }
    const ctrl = getFileController(room.presenter, workspace);
    const settings = getFileShareSettings(room.presenter, workspace);
    const rec: DbMeetingFileRecord = {
      id: `file-${crypto.randomUUID().slice(0, 10)}`,
      roomId: room.id,
      workspace,
      title: defaultTitle,
      ownerId: room.hostId,
      ownerAuthUserId: room.hostAuthUserId,
      ownerName,
      controllerId: ctrl?.controllerId ?? null,
      controllerAuthUserId: ctrl?.controllerAuthUserId ?? null,
      controllerName: ctrl?.controllerName ?? null,
      shareSettings: { ...settings },
      stateBytes: Y.encodeStateAsUpdate(doc),
      createdAt: room.createdAt || now,
      updatedAt: now,
    };
    room.files.set(rec.id, rec);
    setActiveFileId(room, workspace, rec.id);
    created.push(rec);
  };

  ensureOne('doc', `${room.title} (Word)`.slice(0, 100), room.docYdoc);
  ensureOne('slides', `${room.title} (Slides)`.slice(0, 100), room.slidesYdoc);
  return created;
}

async function syncActiveFileState(
  room: RoomRuntime,
  workspace: WorkspaceTab,
  sbOverride?: SbClient,
  explicitStateBytes?: Uint8Array
): Promise<boolean> {
  if (!room.files) room.files = new Map();
  const activeId = getActiveFileId(room, workspace);
  if (!activeId) return true;
  const rec = room.files.get(activeId);
  if (!rec) return true;

  const targetDoc = workspace === 'doc' ? room.docYdoc : room.slidesYdoc;
  const ctrl = getFileController(room.presenter, workspace);
  const settings = getFileShareSettings(room.presenter, workspace);
  rec.stateBytes = explicitStateBytes ?? Y.encodeStateAsUpdate(targetDoc);
  rec.controllerId = ctrl?.controllerId ?? null;
  rec.controllerAuthUserId = ctrl?.controllerAuthUserId ?? null;
  rec.controllerName = ctrl?.controllerName ?? null;
  rec.shareSettings = { ...settings };
  rec.updatedAt = Date.now();

  const sb = sbOverride ?? getPersistenceClient(room);
  if (!sb) return true;
  const ok = await upsertMeetingFile(sb, rec);
  if (!ok) {
    if (!room.dirtyFileIds) room.dirtyFileIds = new Set();
    room.dirtyFileIds.add(rec.id);
  } else {
    room.dirtyFileIds?.delete(rec.id);
  }
  return ok;
}

export async function registerImportedMeetingFile(input: {
  room: RoomRuntime;
  workspace: WorkspaceTab;
  actor: Participant;
  fileName: string;
  prevStateBytes: Uint8Array;
  newStateBytes: Uint8Array;
  sb?: SbClient;
}): Promise<DbMeetingFileRecord> {
  const { room, workspace, actor, fileName, prevStateBytes, newStateBytes, sb } = input;
  const createdDefaults = ensureDefaultMeetingFiles(room);
  const writerSb = sb ?? getPersistenceClient(room);
  if (writerSb) {
    for (const def of createdDefaults) {
      await upsertMeetingFile(writerSb, def);
    }
  }

  // Save the previously active file before switching workspace to the newly imported file
  await syncActiveFileState(room, workspace, writerSb ?? undefined, prevStateBytes);

  const now = Date.now();
  const shareSettings: SharedFileEditSettings = {
    editMode: 'all',
    allowedEditorIds: [],
    requireApproval: true,
    autoApprovedEditorIds: [],
  };
  const record: DbMeetingFileRecord = {
    id: `file-${crypto.randomUUID().slice(0, 10)}`,
    roomId: room.id,
    workspace,
    title: stripFileExtension(fileName),
    ownerId: actor.id,
    ownerAuthUserId: actor.authUserId,
    ownerName: actor.name,
    controllerId: actor.id,
    controllerAuthUserId: actor.authUserId,
    controllerName: actor.name,
    shareSettings,
    stateBytes: newStateBytes,
    createdAt: now,
    updatedAt: now,
  };

  room.files.set(record.id, record);
  setActiveFileId(room, workspace, record.id);
  const nextControllers = { ...(room.presenter.fileControllers ?? {}) };
  nextControllers[workspace] = {
    controllerId: actor.id,
    controllerAuthUserId: actor.authUserId,
    controllerName: actor.name,
  };
  const nextSettingsMap = { ...(room.presenter.fileShareSettings ?? {}) };
  nextSettingsMap[workspace] = { ...shareSettings };
  room.presenter.fileControllers = nextControllers;
  room.presenter.fileShareSettings = nextSettingsMap;
  if (room.presenter.activeWorkspace === workspace) {
    room.presenter.controllerId = actor.id;
    room.presenter.controllerAuthUserId = actor.authUserId;
    room.presenter.controllerName = actor.name;
    room.presenter.shareSettings = { ...shareSettings };
  }
  room.presenter.syncVersion += 1;

  if (writerSb) {
    await upsertMeetingFile(writerSb, record);
    void trackRoomWrite(room, updateRoomGovernance(writerSb, room.id, { presenter: room.presenter }));
  }
  void publishRoomEvent(room.id, { eventType: 'MEETING_FILES_UPDATED' });
  return record;
}

async function activateMeetingFile(
  room: RoomRuntime,
  fileRecord: DbMeetingFileRecord,
  sbOverride?: SbClient
): Promise<void> {
  const workspace = fileRecord.workspace;
  const currentActiveId = getActiveFileId(room, workspace);
  if (currentActiveId !== fileRecord.id) {
    await syncActiveFileState(room, workspace, sbOverride);
    const targetDoc = workspace === 'doc' ? room.docYdoc : room.slidesYdoc;
    revertYDocToSnapshot(targetDoc, workspace, fileRecord.stateBytes, 'file-switch');
    setActiveFileId(room, workspace, fileRecord.id);
  }

  const nextControllers = { ...(room.presenter.fileControllers ?? {}) };
  if (fileRecord.controllerId || fileRecord.controllerAuthUserId) {
    nextControllers[workspace] = {
      controllerId: fileRecord.controllerId || '',
      controllerAuthUserId: fileRecord.controllerAuthUserId || '',
      controllerName: fileRecord.controllerName || fileRecord.ownerName || 'Controller',
    };
  } else {
    delete nextControllers[workspace];
  }
  const nextSettingsMap = { ...(room.presenter.fileShareSettings ?? {}) };
  nextSettingsMap[workspace] = sanitizeShareSettings(fileRecord.shareSettings);

  room.presenter.fileControllers = nextControllers;
  room.presenter.fileShareSettings = nextSettingsMap;
  if (room.presenter.activeWorkspace === workspace) {
    const activeCtrl = nextControllers[workspace];
    if (activeCtrl) {
      room.presenter.controllerId = activeCtrl.controllerId;
      room.presenter.controllerAuthUserId = activeCtrl.controllerAuthUserId;
      room.presenter.controllerName = activeCtrl.controllerName;
    } else {
      room.presenter.isSharing = false;
      delete room.presenter.controllerId;
      delete room.presenter.controllerAuthUserId;
      delete room.presenter.controllerName;
    }
    room.presenter.shareSettings = nextSettingsMap[workspace];
  }
  room.presenter.syncVersion += 1;

  const sb = sbOverride ?? getPersistenceClient(room);
  if (sb) {
    void trackRoomWrite(room, updateRoomGovernance(sb, room.id, { presenter: room.presenter }));
  }
  await flushRoomYDocs(room, sb ?? undefined);
}

export async function flushRoomYDocs(room: RoomRuntime, sbOverride?: SbClient): Promise<void> {
  if (room.saveTimer) {
    clearTimeout(room.saveTimer);
    room.saveTimer = null;
  }
  const sb = sbOverride ?? getPersistenceClient(room);
  if (!sb) return;

  // Serialize flushes per room so an older snapshot can never finish after and overwrite a newer one.
  room.saveDirty = true;
  if (room.saveInFlight) {
    await room.saveInFlight;
    if (!room.saveDirty) return;
  }

  const runLoop = async (): Promise<void> => {
    let lastFailed = false;
    while (room.saveDirty) {
      room.saveDirty = false;
      const docState = Y.encodeStateAsUpdate(room.docYdoc);
      const slidesState = Y.encodeStateAsUpdate(room.slidesYdoc);
      const activeDocId = getActiveFileId(room, 'doc');
      const activeSlidesId = getActiveFileId(room, 'slides');

      const snapshotOk = await saveYjsSnapshot(sb, room.id, docState, slidesState);
      const [docFileOk, slidesFileOk] = await Promise.all([
        syncActiveFileState(room, 'doc', sb, docState),
        syncActiveFileState(room, 'slides', sb, slidesState),
      ]);

      let dirtyFilesOk = true;
      if (room.dirtyFileIds && room.dirtyFileIds.size > 0) {
        const extraIds = Array.from(room.dirtyFileIds).filter(
          (id) => id !== activeDocId && id !== activeSlidesId
        );
        const results = await Promise.all(
          extraIds.map(async (id) => {
            const rec = room.files?.get(id);
            if (!rec) {
              room.dirtyFileIds?.delete(id);
              return true;
            }
            const ok = await upsertMeetingFile(sb, rec);
            if (ok) room.dirtyFileIds?.delete(id);
            return ok;
          })
        );
        dirtyFilesOk = results.every(Boolean);
      }

      if (!snapshotOk || !docFileOk || !slidesFileOk || !dirtyFilesOk) {
        lastFailed = true;
        room.saveDirty = true;
        break;
      }
      room.saveRetryCount = 0;
    }

    if (lastFailed) {
      const attempt = Math.min(4, (room.saveRetryCount ?? 0) + 1);
      room.saveRetryCount = attempt;
      const retryDelayMs = Math.min(15_000, 3_000 * Math.pow(2, attempt - 1));
      if (!room.saveTimer) {
        room.saveTimer = setTimeout(() => {
          room.saveTimer = null;
          void flushRoomYDocs(room);
        }, retryDelayMs);
        room.saveTimer.unref?.();
      }
    }
  };

  const promise = runLoop().finally(() => {
    if (room.saveInFlight === promise) {
      room.saveInFlight = null;
    }
  });
  room.saveInFlight = promise;
  await promise;
}

function wireRoomYDocs(room: RoomRuntime): void {
  room.docYdoc.on('update', (update: Uint8Array, origin: unknown) => {
    if (
      origin !== 'db-load' &&
      origin !== 'approval' &&
      origin !== 'undo' &&
      origin !== 'file-switch'
    ) {
      bumpCommitVersion(room, 'doc');
    }
    scheduleRoomSave(room);
    const payloadUpdate =
      origin === 'docx-import' || origin === 'file-switch' || origin === 'redis-sync'
        ? Y.encodeStateAsUpdate(room.docYdoc)
        : update;
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, CH_DOC_SYNC);
    syncProtocol.writeUpdate(enc, payloadUpdate);
    const msg = encoding.toUint8Array(enc);
    for (const [uid, conn] of room.connections.entries()) {
      if (origin !== uid && conn.ws.readyState === 1) {
        conn.ws.send(msg);
      }
    }
  });

  room.slidesYdoc.on('update', (update: Uint8Array, origin: unknown) => {
    if (
      origin !== 'db-load' &&
      origin !== 'approval' &&
      origin !== 'undo' &&
      origin !== 'file-switch'
    ) {
      bumpCommitVersion(room, 'slides');
    }
    scheduleRoomSave(room);
    const payloadUpdate =
      origin === 'slides-import' || origin === 'file-switch' || origin === 'redis-sync'
        ? Y.encodeStateAsUpdate(room.slidesYdoc)
        : update;
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, CH_SLIDES_SYNC);
    syncProtocol.writeUpdate(enc, payloadUpdate);
    const msg = encoding.toUint8Array(enc);
    for (const [uid, conn] of room.connections.entries()) {
      if (origin !== uid && conn.ws.readyState === 1) {
        conn.ws.send(msg);
      }
    }
  });

  room.docAwareness.on(
    'update',
    (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown
    ) => {
      const changed = added.concat(updated, removed);
      const connOrigin =
        origin && typeof origin === 'object' && 'userId' in origin
          ? (origin as ActiveConnection)
          : null;
      if (connOrigin) {
        added.forEach((id) => connOrigin.docAwarenessIds.add(id));
        removed.forEach((id) => connOrigin.docAwarenessIds.delete(id));
        const sender = room.participants.get(connOrigin.userId);
        if (sender) {
          sanitizeAwarenessUser(room.docAwareness, added.concat(updated), sender);
        }
      }
      const enc = encoding.createEncoder();
      encoding.writeUint8(enc, CH_DOC_AWARENESS);
      encoding.writeVarUint8Array(
        enc,
        awarenessProtocol.encodeAwarenessUpdate(room.docAwareness, changed)
      );
      const msg = encoding.toUint8Array(enc);
      for (const conn of room.connections.values()) {
        if (conn !== connOrigin && conn.ws.readyState === 1) {
          conn.ws.send(msg);
        }
      }
    }
  );

  room.slidesAwareness.on(
    'update',
    (
      { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
      origin: unknown
    ) => {
      const changed = added.concat(updated, removed);
      const connOrigin =
        origin && typeof origin === 'object' && 'userId' in origin
          ? (origin as ActiveConnection)
          : null;
      if (connOrigin) {
        added.forEach((id) => connOrigin.slidesAwarenessIds.add(id));
        removed.forEach((id) => connOrigin.slidesAwarenessIds.delete(id));
        const sender = room.participants.get(connOrigin.userId);
        if (sender) {
          sanitizeAwarenessUser(room.slidesAwareness, added.concat(updated), sender);
        }
      }
      const enc = encoding.createEncoder();
      encoding.writeUint8(enc, CH_SLIDES_AWARENESS);
      encoding.writeVarUint8Array(
        enc,
        awarenessProtocol.encodeAwarenessUpdate(room.slidesAwareness, changed)
      );
      const msg = encoding.toUint8Array(enc);
      for (const conn of room.connections.values()) {
        if (conn !== connOrigin && conn.ws.readyState === 1) {
          conn.ws.send(msg);
        }
      }
    }
  );
}

export function resolveInitialRoomYDocs(
  snapshot: { docState: Uint8Array; slidesState: Uint8Array } | null,
  dbFiles: DbMeetingFileRecord[],
  presenter: PresenterState,
  title: string,
  docYdoc: Y.Doc,
  slidesYdoc: Y.Doc
): { seededDoc: boolean; seededSlides: boolean } {
  const findFallbackFile = (workspace: WorkspaceTab): DbMeetingFileRecord | undefined => {
    const activeId = workspace === 'doc' ? presenter.activeDocFileId : presenter.activeSlidesFileId;
    if (activeId) {
      const exact = dbFiles.find((f) => f.id === activeId && f.stateBytes.byteLength > 0);
      if (exact) return exact;
    }
    const candidates = dbFiles
      .filter((f) => f.workspace === workspace && f.stateBytes.byteLength > 0)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return candidates[0];
  };

  let loadedDoc = false;
  let loadedSlides = false;

  if (snapshot && snapshot.docState.byteLength > 0) {
    Y.applyUpdate(docYdoc, snapshot.docState, 'db-load');
    loadedDoc = true;
  } else {
    const docFile = findFallbackFile('doc');
    if (docFile) {
      Y.applyUpdate(docYdoc, docFile.stateBytes, 'db-load');
      loadedDoc = true;
    }
  }

  if (snapshot && snapshot.slidesState.byteLength > 0) {
    Y.applyUpdate(slidesYdoc, snapshot.slidesState, 'db-load');
    loadedSlides = true;
  } else {
    const slidesFile = findFallbackFile('slides');
    if (slidesFile) {
      Y.applyUpdate(slidesYdoc, slidesFile.stateBytes, 'db-load');
      loadedSlides = true;
    }
  }

  if (!loadedDoc || !loadedSlides) {
    const tmpDoc = new Y.Doc();
    const tmpSlides = new Y.Doc();
    try {
      seedBlankWorkspace(tmpDoc, tmpSlides, title);
      if (!loadedDoc) {
        Y.applyUpdate(docYdoc, Y.encodeStateAsUpdate(tmpDoc), 'db-load');
      }
      if (!loadedSlides) {
        Y.applyUpdate(slidesYdoc, Y.encodeStateAsUpdate(tmpSlides), 'db-load');
      }
    } finally {
      tmpDoc.destroy();
      tmpSlides.destroy();
    }
  }

  return { seededDoc: !loadedDoc, seededSlides: !loadedSlides };
}

export async function getOrLoadRoomById(
  sb: SbClient | null,
  roomId: string,
  memberToken = ''
): Promise<RoomRuntime | null> {
  const cached = activeRooms.get(roomId);
  if (cached) {
    if (memberToken) cached.lastMemberToken = memberToken;
    return cached;
  }

  const client = sb ?? supabaseAdmin;
  if (!client) return null;

  const row = await getRoomById(client, roomId);
  if (!row) return null;

  const [snapshot, participantList, chat, auditLogs, dbFiles] = await Promise.all([
    loadYjsSnapshot(client, row.id),
    loadParticipantsForRoom(client, row.id),
    loadChatMessages(client, row.id),
    loadAuditLogs(client, row.id),
    loadMeetingFiles(client, row.id),
  ]);

  const docYdoc = new Y.Doc();
  const slidesYdoc = new Y.Doc();
  const hasSnapshot = Boolean(
    snapshot && (snapshot.docState.byteLength > 0 || snapshot.slidesState.byteLength > 0)
  );
  const hasFiles = dbFiles.some((f) => f.stateBytes.byteLength > 0);
  if (hasSnapshot || hasFiles) {
    const { seededDoc, seededSlides } = resolveInitialRoomYDocs(
      snapshot,
      dbFiles,
      row.presenter_json,
      row.title,
      docYdoc,
      slidesYdoc
    );
    if (seededDoc || seededSlides || !hasSnapshot) {
      await saveYjsSnapshot(
        supabaseAdmin ?? client,
        row.id,
        Y.encodeStateAsUpdate(docYdoc),
        Y.encodeStateAsUpdate(slidesYdoc)
      );
    }
  } else {
    // Rooms created via Edge Function start with empty Yjs blobs.
    // Serialize and persist initial seed so every instance shares the exact same Yjs clientID/clocks.
    let seedLock = await acquireDistributedLock(`seed:${row.id}`, 10_000);
    if (!seedLock) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      seedLock = await acquireDistributedLock(`seed:${row.id}`, 10_000);
    }
    try {
      const rechecked =
        seedLock && seedLock.startsWith('local-')
          ? null
          : await loadYjsSnapshot(client, row.id);
      if (
        rechecked &&
        (rechecked.docState.byteLength > 0 || rechecked.slidesState.byteLength > 0)
      ) {
        if (rechecked.docState.byteLength > 0)
          Y.applyUpdate(docYdoc, rechecked.docState, 'db-load');
        if (rechecked.slidesState.byteLength > 0)
          Y.applyUpdate(slidesYdoc, rechecked.slidesState, 'db-load');
      } else {
        seedBlankWorkspace(docYdoc, slidesYdoc, row.title);
        if (seedLock) {
          await saveYjsSnapshot(
            supabaseAdmin ?? client,
            row.id,
            Y.encodeStateAsUpdate(docYdoc),
            Y.encodeStateAsUpdate(slidesYdoc)
          );
        }
      }
    } finally {
      if (seedLock) await releaseDistributedLock(`seed:${row.id}`, seedLock);
    }
  }

  const participants = new Map<string, Participant>();
  for (const p of participantList) {
    participants.set(p.id, p);
  }

  const runtime: RoomRuntime = {
    id: row.id,
    code: row.code,
    title: row.title,
    agenda: row.agenda,
    hasPasscode: row.has_passcode,
    hostId: row.host_participant_id,
    hostAuthUserId: row.host_user_id,
    status: row.status,
    createdAt: row.created_at,
    endedAt: row.ended_at,
    policies: row.policies_json,
    presenter: row.presenter_json,
    participants,
    waitingRoom: new Map(),
    waitingSockets: new Map(),
    connections: new Map(),
    remoteOnline: new Map(),
    remotePresenceTs: new Map(),
    pendingDisconnectTimers: new Map(),
    participantsSyncedAt: Date.now(),
    chat,
    auditLogs,
    pendingFileChanges: new Map(),
    commitHistory: [],
    files: new Map(dbFiles.map((f) => [f.id, f])),
    docYdoc,
    slidesYdoc,
    docAwareness: new awarenessProtocol.Awareness(docYdoc),
    slidesAwareness: new awarenessProtocol.Awareness(slidesYdoc),
    saveTimer: null,
    saveInFlight: null,
    saveDirty: false,
    saveRetryCount: 0,
    dirtyFileIds: new Set(),
    pendingWrites: new Set(),
    emptySince: null,
    emptyCloseTimer: null,
    durationCloseTimer: null,
    lastMemberToken: memberToken,
    memberTokens: new Map(),
  };

  wireRoomYDocs(runtime);
  const createdDefaults = ensureDefaultMeetingFiles(runtime);
  if (createdDefaults.length > 0 && sb) {
    for (const rec of createdDefaults) {
      void trackRoomWrite(runtime, upsertMeetingFile(sb, rec));
    }
  }
  activeRooms.set(runtime.id, runtime);
  scheduleDurationEndTimer(runtime);
  if (runtime.status === 'ACTIVE' && runtime.connections.size === 0) {
    scheduleEmptyRoomClose(runtime);
  }
  return runtime;
}

export async function getOrLoadRoomByCode(
  sb: SbClient | null,
  code: string,
  memberToken = ''
): Promise<RoomRuntime | null> {
  for (const room of activeRooms.values()) {
    if (room.code.toUpperCase() === code.trim().toUpperCase()) {
      if (memberToken) room.lastMemberToken = memberToken;
      return room;
    }
  }
  const client = sb ?? supabaseAdmin;
  if (!client) return null;
  const row = await getRoomByCode(client, code);
  if (!row) return null;
  return getOrLoadRoomById(client, row.id, memberToken);
}

export function buildRoomSnapshot(
  room: RoomRuntime,
  viewer?: Participant | null
): RoomSnapshot {
  pruneStaleRemoteOnline(room);
  const isController = !viewer ? false : isHostOrCoHost(viewer.role);
  const pendingList = room.pendingFileChanges ? Array.from(room.pendingFileChanges.values()) : [];
  const visiblePending: PendingFileChangeMeta[] = pendingList
    .filter((entry) =>
      !viewer
        ? false
        : isFileController(room, viewer, entry.workspace) || entry.authorId === viewer.id
    )
    .map(({ updateBytes: _omit, ...meta }) => ({
      ...meta,
      hasConflict:
        typeof meta.baseVersion === 'number' &&
        meta.baseVersion < getCurrentCommitVersion(room, meta.workspace),
    }))
    .sort((a, b) => b.createdAt - a.createdAt);

  const visibleHistory: CommitHistoryMeta[] = viewer
    ? (room.commitHistory ?? [])
        .filter((entry) => isFileController(room, viewer, entry.workspace))
        .map(({ prevStateBytes: _omit, ...meta }) => meta)
        .reverse()
    : [];

  const visiblePolicies: RoomPolicies = isController
    ? { ...room.policies }
    : { ...room.policies, bannedUserIds: undefined };

  return {
    id: room.id,
    code: room.code,
    title: room.title,
    agenda: room.agenda,
    hasPasscode: room.hasPasscode,
    hostId: room.hostId,
    hostAuthUserId: room.hostAuthUserId,
    status: room.status,
    createdAt: room.createdAt,
    endedAt: room.endedAt,
    policies: visiblePolicies,
    presenter: { ...room.presenter },
    participants: Array.from(room.participants.values()).map((p) => {
      const online = isParticipantOnline(room, p.id);
      const normalized = p.online === online ? p : { ...p, online };
      return isController || !viewer || p.id === viewer.id
        ? normalized
        : { ...normalized, email: '' };
    }),
    waitingRoom: isController ? Array.from(room.waitingRoom.values()) : [],
    chat: room.chat.slice(-120),
    auditLogs: isController ? room.auditLogs.slice(0, 60) : [],
    pendingFileChanges: visiblePending,
    commitHistory: visibleHistory,
    meetingFiles: room.files
      ? Array.from(room.files.values())
          .map(toMeetingFileMeta)
          .sort((a, b) => b.updatedAt - a.updatedAt)
      : [],
  };
}

export function broadcastRoomSnapshot(room: RoomRuntime): void {
  const fullSnapshot = buildRoomSnapshot(room, null);
  void cacheSetJson(roomSnapshotCacheKey(room.id), fullSnapshot, 7200);
  void cacheSetJson(
    roomCodeCacheKey(room.code),
    { id: room.id, code: room.code, title: room.title, status: room.status },
    60
  );
  for (const [uid, conn] of room.connections.entries()) {
    if (conn.ws.readyState === 1) {
      const recipient = room.participants.get(uid) ?? null;
      const snapshot = buildRoomSnapshot(room, recipient);
      conn.ws.send(JSON.stringify({ type: 'ROOM_SNAPSHOT', snapshot, selfId: uid }));
    }
  }
}

function sendJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === 1) {
    ws.send(JSON.stringify(payload));
  }
}

export function recordAudit(
  room: RoomRuntime,
  actorName: string,
  action: string,
  details = '',
  actorUserId?: string | null,
  sbOverride?: SbClient
): void {
  const entry: AuditEntry = {
    id: `aud-${crypto.randomUUID().slice(0, 8)}`,
    roomId: room.id,
    actorName,
    action,
    details,
    createdAt: Date.now(),
  };
  room.auditLogs.unshift(entry);
  if (room.auditLogs.length > 80) room.auditLogs.length = 80;

  const sb = sbOverride ?? getPersistenceClient(room);
  if (sb) {
    void insertAuditLog(sb, entry, isGuestAuthId(actorUserId) ? null : actorUserId);
  }
}

export async function createMeetingRoom(input: {
  sb: SbClient;
  memberToken: string;
  authUser: AuthTokenPayload;
  title: string;
  agenda?: string;
  passcode?: string;
  waitingRoomEnabled?: boolean;
  allowSelfUnmute?: boolean;
  initialWorkspace?: 'slides' | 'doc';
  policies?: Partial<RoomPolicies>;
}): Promise<{ room: RoomRuntime; host: Participant; token: string }> {
  const roomId = `rm-${crypto.randomUUID()}`;
  let code = generateRoomCode();
  while (await getRoomByCode(input.sb, code)) {
    code = generateRoomCode();
  }

  const hostId = `usr-${crypto.randomUUID().slice(0, 10)}`;
  const now = Date.now();
  const policies: RoomPolicies = {
    waitingRoomEnabled: Boolean(
      input.policies?.waitingRoomEnabled ?? input.waitingRoomEnabled
    ),
    isLocked: Boolean(input.policies?.isLocked ?? false),
    allowSelfUnmute:
      input.policies?.allowSelfUnmute !== undefined
        ? Boolean(input.policies.allowSelfUnmute)
        : input.allowSelfUnmute !== undefined
          ? Boolean(input.allowSelfUnmute)
          : true,
    docLocked: Boolean(input.policies?.docLocked ?? false),
    slidesLocked: Boolean(input.policies?.slidesLocked ?? false),
    lockFreeRoam: Boolean(input.policies?.lockFreeRoam ?? false),
    priorityAudioDucking:
      input.policies?.priorityAudioDucking !== undefined
        ? Boolean(input.policies.priorityAudioDucking)
        : true,
    allowParticipantTools:
      input.policies?.allowParticipantTools !== undefined
        ? Boolean(input.policies.allowParticipantTools)
        : true,
    toolsPermissionOverrides: input.policies?.toolsPermissionOverrides ?? {},
    durationHours: input.policies?.durationHours ?? null,
    scheduledEndAt: input.policies?.scheduledEndAt ?? null,
  };
  const presenter: PresenterState = {
    presenterId: hostId,
    activeWorkspace: input.initialWorkspace === 'doc' ? 'doc' : 'slides',
    activeSlideIndex: 0,
    syncVersion: 1,
  };

  const passcodeHash = input.passcode?.trim() ? hashPasscode(input.passcode) : null;
  const cleanTitle = input.title.trim() || 'Untitled Meeting';

  await insertRoom(input.sb, {
    id: roomId,
    code,
    title: cleanTitle,
    agenda: input.agenda?.trim() || '',
    passcodeHash,
    hostId,
    hostAuthUserId: input.authUser.userId,
    policies,
    presenter,
    createdAt: now,
  });

  const docYdoc = new Y.Doc();
  const slidesYdoc = new Y.Doc();
  seedBlankWorkspace(docYdoc, slidesYdoc, cleanTitle);
  await saveYjsSnapshot(
    input.sb,
    roomId,
    Y.encodeStateAsUpdate(docYdoc),
    Y.encodeStateAsUpdate(slidesYdoc)
  );

  const host: Participant = {
    id: hostId,
    authUserId: input.authUser.userId,
    roomId,
    email: input.authUser.email,
    name: input.authUser.name,
    color: COLLAB_COLORS[0],
    role: 'HOST',
    canSpeak: true,
    forceMuted: false,
    isMuted: true,
    isSpeaking: false,
    audioLevel: 0,
    handRaised: false,
    handRaisedAt: null,
    canEditDoc: true,
    canEditSlide: true,
    online: false,
    joinedAt: now,
  };
  await upsertParticipant(input.sb, host, true);

  const runtime = (await getOrLoadRoomById(input.sb, roomId, input.memberToken))!;
  if (input.memberToken) {
    runtime.memberTokens.set(host.id, input.memberToken);
  }
  recordAudit(runtime, host.name, 'ROOM_CREATED', `Created (${code})`, input.authUser.userId, input.sb);
  broadcastRoomSnapshot(runtime);

  const token = signSessionToken({
    roomId,
    roomCode: code,
    userId: host.id,
    authUserId: input.authUser.userId,
    email: input.authUser.email,
    name: host.name,
  });

  return { room: runtime, host, token };
}

export async function joinMeetingRoom(input: {
  sb: SbClient;
  memberToken: string;
  authUser: AuthTokenPayload;
  code: string;
  passcode?: string;
  requestedRole?: 'EDITOR' | 'VIEWER';
}): Promise<
  | { status: 'ACTIVE'; token: string; participant: Participant; room: RoomRuntime }
  | { status: 'WAITING'; ticketToken: string; waitId: string; room: RoomRuntime }
  | { status: 'ERROR'; code: number; error: string }
> {
  const row = await getRoomByCode(input.sb, input.code);
  if (!row) {
    return { status: 'ERROR', code: 404, error: 'Room not found.' };
  }
  const room = (await getOrLoadRoomById(input.sb, row.id, input.memberToken))!;

  if (room.status === 'ENDED') {
    return { status: 'ERROR', code: 410, error: 'Meeting has ended.' };
  }

  if (room.policies.bannedUserIds?.includes(input.authUser.userId)) {
    return {
      status: 'ERROR',
      code: 403,
      error: 'You were removed from this meeting by the host.',
    };
  }

  const existing = Array.from(room.participants.values()).find(
    (p) => p.authUserId === input.authUser.userId
  );
  if (existing) {
    if (input.memberToken) {
      room.memberTokens.set(existing.id, input.memberToken);
    }
    const token = signSessionToken({
      roomId: room.id,
      roomCode: room.code,
      userId: existing.id,
      authUserId: existing.authUserId,
      email: existing.email,
      name: existing.name,
    });
    return { status: 'ACTIVE', token, participant: existing, room };
  }

  if (room.policies.isLocked) {
    return {
      status: 'ERROR',
      code: 423,
      error: 'Meeting is locked by the host.',
    };
  }
  if (room.participants.size >= MAX_ROOM_PARTICIPANTS) {
    return {
      status: 'ERROR',
      code: 409,
      error: `Meeting is full (maximum ${MAX_ROOM_PARTICIPANTS} participants).`,
    };
  }
  if (row.has_passcode) {
    if (!input.passcode?.trim()) {
      return { status: 'ERROR', code: 401, error: 'Passcode required.' };
    }
    const attemptLimit = await consumeDistributedRateLimit(
      `pass:${row.id}:${input.authUser.userId}`,
      300_000,
      5
    );
    if (!attemptLimit.allowed) {
      return {
        status: 'ERROR',
        code: 429,
        error: 'Too many passcode attempts. Please wait before trying again.',
      };
    }
    const storedHash = await getRoomPasscodeHash(input.sb, row.id);
    const valid = storedHash ? verifyPasscodeHash(input.passcode, storedHash) : false;
    if (!valid) {
      return { status: 'ERROR', code: 401, error: 'Invalid passcode.' };
    }
  }

  if (room.policies.waitingRoomEnabled) {
    let existingWait = Array.from(room.waitingRoom.values()).find(
      (w) => w.authUserId === input.authUser.userId
    );
    if (!existingWait) {
      const waitId = `wait-${crypto.randomUUID().slice(0, 10)}`;
      existingWait = {
        id: waitId,
        authUserId: input.authUser.userId,
        email: input.authUser.email,
        name: input.authUser.name,
        requestedAt: Date.now(),
      };
      room.waitingRoom.set(waitId, existingWait);
      recordAudit(room, input.authUser.name, 'ENTERED_LOBBY', input.authUser.email, input.authUser.userId, input.sb);
      broadcastRoomSnapshot(room);
    }

    const ticketToken = signSessionToken({
      roomId: room.id,
      roomCode: room.code,
      userId: existingWait.id,
      authUserId: input.authUser.userId,
      email: input.authUser.email,
      name: input.authUser.name,
      waiting: true,
    });
    return { status: 'WAITING', ticketToken, waitId: existingWait.id, room };
  }

  const role: Role = input.requestedRole === 'VIEWER' ? 'VIEWER' : 'EDITOR';
  const participant = await addParticipantToRoom(
    room,
    input.authUser.userId,
    input.authUser.email,
    input.authUser.name,
    role,
    input.sb
  );
  if (input.memberToken) {
    room.memberTokens.set(participant.id, input.memberToken);
  }
  const token = signSessionToken({
    roomId: room.id,
    roomCode: room.code,
    userId: participant.id,
    authUserId: participant.authUserId,
    email: participant.email,
    name: participant.name,
  });

  return { status: 'ACTIVE', token, participant, room };
}

export async function getGuestRoomInfo(
  sb: SbClient | null,
  code: string
): Promise<GuestRoomInfo | null> {
  const cleanCode = code.trim().toUpperCase();
  if (!cleanCode) return null;

  for (const room of activeRooms.values()) {
    if (room.code.toUpperCase() === cleanCode) {
      return {
        code: room.code,
        title: room.title,
        agenda: room.agenda,
        status: room.status,
        hasPasscode: room.hasPasscode,
        waitingRoomEnabled: Boolean(room.policies.waitingRoomEnabled),
        isLocked: Boolean(room.policies.isLocked),
        isFull: room.participants.size >= MAX_ROOM_PARTICIPANTS,
      };
    }
  }

  const client = sb ?? supabaseAdmin;
  if (!client) return null;
  const row = await getRoomByCode(client, cleanCode);
  if (!row) return null;
  const participants = await loadParticipantsForRoom(client, row.id);
  return {
    code: row.code,
    title: row.title,
    agenda: row.agenda,
    status: row.status,
    hasPasscode: row.has_passcode,
    waitingRoomEnabled: Boolean(row.policies_json?.waitingRoomEnabled),
    isLocked: Boolean(row.policies_json?.isLocked),
    isFull: participants.length >= MAX_ROOM_PARTICIPANTS,
  };
}

export async function joinMeetingRoomAsGuest(input: {
  sb?: SbClient | null;
  code: string;
  displayName: string;
  passcode?: string;
  requestedRole?: 'EDITOR' | 'VIEWER';
  clientIp?: string;
}): Promise<
  | { status: 'ACTIVE'; token: string; participant: Participant; room: RoomRuntime }
  | { status: 'WAITING'; ticketToken: string; waitId: string; room: RoomRuntime }
  | { status: 'ERROR'; code: number; error: string }
> {
  const cleanName = typeof input.displayName === 'string' ? input.displayName.trim().slice(0, 60) : '';
  if (!cleanName) {
    return { status: 'ERROR', code: 400, error: 'Display name is required.' };
  }

  const client = input.sb ?? supabaseAdmin;
  const room = await getOrLoadRoomByCode(client, input.code);
  if (!room) {
    return { status: 'ERROR', code: 404, error: 'Room not found.' };
  }
  if (room.status === 'ENDED') {
    return { status: 'ERROR', code: 410, error: 'Meeting has ended.' };
  }
  if (room.policies.isLocked) {
    return {
      status: 'ERROR',
      code: 423,
      error: 'Meeting is locked by the host.',
    };
  }
  if (room.participants.size >= MAX_ROOM_PARTICIPANTS) {
    return {
      status: 'ERROR',
      code: 409,
      error: `Meeting is full (maximum ${MAX_ROOM_PARTICIPANTS} participants).`,
    };
  }

  if (room.hasPasscode) {
    if (!input.passcode?.trim()) {
      return { status: 'ERROR', code: 401, error: 'Passcode required.' };
    }
    const attemptLimit = await consumeDistributedRateLimit(
      `pass:${room.id}:ip:${input.clientIp || 'guest'}`,
      300_000,
      5
    );
    if (!attemptLimit.allowed) {
      return {
        status: 'ERROR',
        code: 429,
        error: 'Too many passcode attempts. Please wait before trying again.',
      };
    }
    if (!client) {
      return { status: 'ERROR', code: 401, error: 'Passcode verification unavailable.' };
    }
    const storedHash = await getRoomPasscodeHash(client, room.id);
    const valid = storedHash ? verifyPasscodeHash(input.passcode, storedHash) : false;
    if (!valid) {
      return { status: 'ERROR', code: 401, error: 'Invalid passcode.' };
    }
  }

  const guestAuthUserId = `guest:${crypto.randomUUID()}`;

  if (room.policies.waitingRoomEnabled) {
    const waitId = `wait-${crypto.randomUUID().slice(0, 10)}`;
    const waitEntry: WaitingUser = {
      id: waitId,
      authUserId: guestAuthUserId,
      email: '',
      name: cleanName,
      requestedAt: Date.now(),
      isGuest: true,
    };
    room.waitingRoom.set(waitId, waitEntry);
    recordAudit(room, cleanName, 'ENTERED_LOBBY', 'Guest', null, client ?? undefined);
    broadcastRoomSnapshot(room);

    const ticketToken = signSessionToken(
      {
        roomId: room.id,
        roomCode: room.code,
        userId: waitId,
        authUserId: guestAuthUserId,
        email: '',
        name: cleanName,
        waiting: true,
        guest: true,
      },
      '1h'
    );
    return { status: 'WAITING', ticketToken, waitId, room };
  }

  const role: Role = input.requestedRole === 'VIEWER' ? 'VIEWER' : 'EDITOR';
  const participant = await addParticipantToRoom(
    room,
    guestAuthUserId,
    '',
    cleanName,
    role,
    client ?? undefined,
    { isGuest: true }
  );
  const token = signSessionToken(
    {
      roomId: room.id,
      roomCode: room.code,
      userId: participant.id,
      authUserId: participant.authUserId,
      email: '',
      name: participant.name,
      guest: true,
    },
    '12h'
  );
  return { status: 'ACTIVE', token, participant, room };
}

async function addParticipantToRoom(
  room: RoomRuntime,
  authUserId: string,
  email: string,
  name: string,
  role: Role,
  sbOverride?: SbClient,
  options?: { isGuest?: boolean }
): Promise<Participant> {
  const isGuest = Boolean(options?.isGuest) || isGuestAuthId(authUserId);
  const userId = `${isGuest ? 'gst' : 'usr'}-${crypto.randomUUID().slice(0, 10)}`;
  const color = COLLAB_COLORS[room.participants.size % COLLAB_COLORS.length];
  const safeRole: Role = isGuest && (role === 'HOST' || role === 'CO_HOST') ? 'EDITOR' : role;
  const isEditorCapable = safeRole !== 'VIEWER';

  const participant: Participant = {
    id: userId,
    authUserId,
    roomId: room.id,
    email: isGuest ? '' : email,
    name,
    color,
    role: safeRole,
    canSpeak: room.policies.allowSelfUnmute || isHostOrCoHost(safeRole) || safeRole === 'PRESENTER',
    forceMuted: false,
    isMuted: true,
    isSpeaking: false,
    audioLevel: 0,
    handRaised: false,
    handRaisedAt: null,
    canEditDoc: isEditorCapable,
    canEditSlide: isEditorCapable,
    online: false,
    joinedAt: Date.now(),
    ...(isGuest ? { isGuest: true } : {}),
  };

  room.participants.set(participant.id, participant);
  const sb = sbOverride ?? getPersistenceClient(room);
  if (sb && !isGuest) {
    await upsertParticipant(sb, participant, true);
  }
  recordAudit(
    room,
    participant.name,
    'JOINED_MEETING',
    isGuest ? `${safeRole} (guest)` : `${safeRole}`,
    isGuest ? null : authUserId,
    sb ?? undefined
  );
  broadcastRoomSnapshot(room);
  return participant;
}

export async function updatePreJoinDetails(input: {
  sb: SbClient | null;
  memberToken: string;
  authUserId: string;
  code: string;
  roomToken: string;
  displayName?: string;
  title?: string;
}): Promise<
  | { status: 'OK'; room: RoomRuntime; participant: Participant }
  | { status: 'ERROR'; code: number; error: string }
> {
  const payload = verifySessionToken(input.roomToken);
  if (!payload || payload.waiting || payload.authUserId !== input.authUserId) {
    return { status: 'ERROR', code: 401, error: 'Invalid room session.' };
  }

  const room = await getOrLoadRoomByCode(input.sb, input.code, input.memberToken);
  if (!room || room.id !== payload.roomId) {
    return { status: 'ERROR', code: 404, error: 'Meeting room not found.' };
  }
  if (room.status === 'ENDED') {
    return { status: 'ERROR', code: 410, error: 'Meeting has ended.' };
  }

  if (room.policies.bannedUserIds?.includes(input.authUserId)) {
    return {
      status: 'ERROR',
      code: 403,
      error: 'You were removed from this meeting by the host.',
    };
  }

  let actor = room.participants.get(payload.userId);
  if (!actor && input.sb && !payload.guest) {
    await syncRoomParticipantsFromDb(room, input.sb, { force: true });
    actor = room.participants.get(payload.userId);
  }
  if (!actor) {
    return { status: 'ERROR', code: 403, error: 'Participant no longer in room.' };
  }

  if (typeof input.title === 'string') {
    const cleanTitle = input.title.trim().slice(0, 120);
    if (!cleanTitle) {
      return { status: 'ERROR', code: 400, error: 'Meeting name cannot be empty.' };
    }
    if (cleanTitle !== room.title) {
      if (isGuestParticipant(actor) || !isHostOrCoHost(actor.role)) {
        return { status: 'ERROR', code: 403, error: 'Only host can name the meeting.' };
      }
      room.title = cleanTitle;
      const writerSb = input.sb ?? getPersistenceClient(room);
      if (writerSb) {
        await updateRoomGovernance(writerSb, room.id, { title: cleanTitle });
      }
      recordAudit(
        room,
        actor.name,
        'MEETING_UPDATED',
        cleanTitle,
        actor.authUserId,
        writerSb ?? undefined
      );
    }
  }

  if (typeof input.displayName === 'string') {
    const cleanName = input.displayName.trim().slice(0, 80);
    if (!cleanName) {
      return { status: 'ERROR', code: 400, error: 'Display name cannot be empty.' };
    }
    if (cleanName !== actor.name) {
      actor.name = cleanName;
      if (!isGuestParticipant(actor)) {
        const writerSb =
          isHostOrCoHost(actor.role) && input.sb
            ? input.sb
            : getPersistenceClient(room) ?? input.sb;
        if (writerSb) {
          await upsertParticipant(writerSb, actor);
        }
      }
    }
  }

  broadcastRoomSnapshot(room);
  return { status: 'OK', room, participant: actor };
}

export async function handleWaitingSocketConnection(
  ws: WebSocket,
  payload: SessionTokenPayload,
  authToken = ''
): Promise<void> {
  const isGuest = Boolean(payload.guest) || isGuestAuthId(payload.authUserId);
  let verifiedAuthToken = '';
  if (!isGuest && authToken) {
    const verified = await verifySupabaseJwt(authToken);
    if (verified && verified.userId === payload.authUserId) {
      verifiedAuthToken = authToken;
    }
  }
  const sb = verifiedAuthToken ? createUserSupabaseClient(verifiedAuthToken) : null;
  const room = await getOrLoadRoomById(sb, payload.roomId, verifiedAuthToken);
  if (!room || room.status === 'ENDED') {
    sendJson(ws, { type: 'DENIED', reason: 'Meeting is unavailable or has ended.' });
    ws.close();
    return;
  }
  let waitEntry = room.waitingRoom.get(payload.userId);
  if (!waitEntry) {
    // Allow signed waiting-room tickets issued by Supabase Edge Function `voxboard-rooms`
    if (room.policies.waitingRoomEnabled && !room.policies.isLocked) {
      waitEntry = {
        id: payload.userId,
        authUserId: payload.authUserId,
        email: isGuest ? '' : payload.email,
        name: payload.name,
        requestedAt: Date.now(),
        ...(isGuest ? { isGuest: true } : {}),
      };
      room.waitingRoom.set(payload.userId, waitEntry);
      broadcastRoomSnapshot(room);
    } else {
      sendJson(ws, { type: 'DENIED', reason: 'Waiting room request expired.' });
      ws.close();
      return;
    }
  }

  room.waitingSockets.set(payload.userId, {
    ws,
    waitId: payload.userId,
    authUserId: payload.authUserId,
    email: payload.email,
    name: waitEntry.name,
  });

  sendJson(ws, {
    type: 'WAITING_STATUS',
    roomTitle: room.title,
    roomCode: room.code,
    agenda: room.agenda,
  });

  ws.on('close', () => {
    room.waitingSockets.delete(payload.userId);
    if (room.waitingRoom.has(payload.userId)) {
      room.waitingRoom.delete(payload.userId);
      broadcastRoomSnapshot(room);
    }
  });
}

function sendInitialSync(ws: WebSocket, room: RoomRuntime): void {
  const docEnc = encoding.createEncoder();
  encoding.writeUint8(docEnc, CH_DOC_SYNC);
  syncProtocol.writeSyncStep1(docEnc, room.docYdoc);
  ws.send(encoding.toUint8Array(docEnc));

  const docStates = Array.from(room.docAwareness.getStates().keys());
  if (docStates.length > 0) {
    const awEnc = encoding.createEncoder();
    encoding.writeUint8(awEnc, CH_DOC_AWARENESS);
    encoding.writeVarUint8Array(
      awEnc,
      awarenessProtocol.encodeAwarenessUpdate(room.docAwareness, docStates)
    );
    ws.send(encoding.toUint8Array(awEnc));
  }

  const slidesEnc = encoding.createEncoder();
  encoding.writeUint8(slidesEnc, CH_SLIDES_SYNC);
  syncProtocol.writeSyncStep1(slidesEnc, room.slidesYdoc);
  ws.send(encoding.toUint8Array(slidesEnc));

  const slidesStates = Array.from(room.slidesAwareness.getStates().keys());
  if (slidesStates.length > 0) {
    const slAwEnc = encoding.createEncoder();
    encoding.writeUint8(slAwEnc, CH_SLIDES_AWARENESS);
    encoding.writeVarUint8Array(
      slAwEnc,
      awarenessProtocol.encodeAwarenessUpdate(room.slidesAwareness, slidesStates)
    );
    ws.send(encoding.toUint8Array(slAwEnc));
  }
}

function containsYjsMutations(payloadAfterChannelByte: Uint8Array): boolean {
  const decoder = decoding.createDecoder(payloadAfterChannelByte);
  const msgType = decoding.readVarUint(decoder);
  if (msgType === syncProtocol.messageYjsSyncStep1) return false;
  if (msgType === syncProtocol.messageYjsSyncStep2 || msgType === syncProtocol.messageYjsUpdate) {
    const updateBytes = decoding.readVarUint8Array(decoder);
    if (updateBytes.byteLength === 0) return false;
    try {
      const decoded = Y.decodeUpdate(updateBytes);
      return decoded.structs.length > 0 || decoded.ds.clients.size > 0;
    } catch {
      return true;
    }
  }
  return false;
}

const MAX_AWARENESS_BYTES = 16 * 1024;

function exceedsYjsDocLimit(doc: Y.Doc, incomingUpdate: Uint8Array): boolean {
  const currentBytes = Y.encodeStateAsUpdate(doc).byteLength;
  return currentBytes + incomingUpdate.byteLength > env.MAX_YJS_DOC_BYTES;
}

function sanitizeAwarenessUser(
  awareness: awarenessProtocol.Awareness,
  addedOrUpdatedIds: number[],
  actor: Participant
): void {
  for (const clientId of addedOrUpdatedIds) {
    const state = awareness.states.get(clientId);
    if (!state || typeof state !== 'object') continue;
    const rawUser = (state as Record<string, unknown>).user;
    if (rawUser && typeof rawUser === 'object') {
      const u = rawUser as Record<string, unknown>;
      if (u.userId !== actor.id || u.name !== actor.name || u.color !== actor.color) {
        (state as Record<string, unknown>).user = {
          userId: actor.id,
          name: actor.name,
          color: actor.color,
        };
      }
    }
  }
}

export async function handleActiveSocketConnection(
  ws: WebSocket,
  payload: SessionTokenPayload,
  authToken = ''
): Promise<void> {
  // Buffer frames sent immediately after WS open so reconnect SyncStep1/queued actions
  // are never dropped while async auth/room DB loading is still running.
  const MAX_EARLY_FRAMES = 64;
  const earlyFrames: Array<{ data: Buffer | ArrayBuffer | Buffer[]; isBinary: boolean }> = [];
  let closedDuringSetup = false;
  const earlyMessageListener = (
    rawData: Buffer | ArrayBuffer | Buffer[],
    isBinary: boolean
  ) => {
    if (earlyFrames.length < MAX_EARLY_FRAMES) {
      earlyFrames.push({ data: rawData, isBinary });
    }
  };
  const earlyCloseListener = () => {
    closedDuringSetup = true;
  };
  ws.on('message', earlyMessageListener);
  ws.once('close', earlyCloseListener);

  const cleanupEarlyListeners = () => {
    ws.off('message', earlyMessageListener);
    ws.off('close', earlyCloseListener);
  };

  const isGuest = Boolean(payload.guest) || isGuestAuthId(payload.authUserId);
  let verifiedAuthToken = '';
  if (!isGuest && authToken) {
    const verified = await verifySupabaseJwt(authToken);
    if (verified && verified.userId === payload.authUserId) {
      verifiedAuthToken = authToken;
    }
  }
  const sb = verifiedAuthToken ? createUserSupabaseClient(verifiedAuthToken) : null;
  const room = await getOrLoadRoomById(sb, payload.roomId, verifiedAuthToken);
  if (closedDuringSetup || ws.readyState !== 1) {
    cleanupEarlyListeners();
    return;
  }
  if (!room) {
    cleanupEarlyListeners();
    sendJson(ws, { type: 'KICKED', reason: 'Meeting room no longer exists.' });
    ws.close();
    return;
  }
  if (room.status === 'ENDED') {
    cleanupEarlyListeners();
    sendJson(ws, { type: 'MEETING_ENDED', endedAt: room.endedAt ?? Date.now() });
    ws.close(4010, 'Meeting ended');
    return;
  }
  if (room.policies.bannedUserIds?.includes(payload.authUserId)) {
    cleanupEarlyListeners();
    sendJson(ws, { type: 'KICKED', reason: 'You were removed from this meeting by the host.' });
    ws.close(4003, 'Removed by host');
    return;
  }
  let participant = room.participants.get(payload.userId);
  if (!participant && !isGuest) {
    // Participants may join via the Supabase Edge Function (`voxboard-rooms`) without touching this Node cache yet.
    await syncRoomParticipantsFromDb(room, sb, { force: true });
    participant = room.participants.get(payload.userId);
  } else {
    // Refresh in case other participants joined via Edge Function before this socket connected.
    await syncRoomParticipantsFromDb(room, sb);
  }
  if (closedDuringSetup || ws.readyState !== 1) {
    cleanupEarlyListeners();
    return;
  }
  if (!participant) {
    cleanupEarlyListeners();
    sendJson(ws, { type: 'KICKED', reason: 'Session revoked.' });
    ws.close();
    return;
  }

  if (verifiedAuthToken) {
    room.lastMemberToken = verifiedAuthToken;
    room.memberTokens.set(participant.id, verifiedAuthToken);
  }

  const oldConn = room.connections.get(participant.id);
  if (oldConn && oldConn.ws !== ws) {
    oldConn.ws.close(4000, 'Reconnected');
  }
  clearPendingDisconnect(room, participant.id);

  const conn: ActiveConnection = {
    ws,
    userId: participant.id,
    docAwarenessIds: new Set(),
    slidesAwarenessIds: new Set(),
  };
  room.connections.set(participant.id, conn);
  participant.online = true;
  clearEmptyRoomCloseTimer(room);
  publishPresenceState(room, participant, true);
  void publishRoomEvent(room.id, { eventType: 'PRESENCE_PING' });

  sendJson(ws, {
    type: 'ROOM_SNAPSHOT',
    snapshot: buildRoomSnapshot(room, participant),
    selfId: participant.id,
  });
  sendInitialSync(ws, room);

  for (const [uid, other] of room.connections.entries()) {
    if (uid !== participant.id && other.ws.readyState === 1) {
      sendJson(other.ws, { type: 'PEER_JOINED', userId: participant.id });
    }
  }
  broadcastRoomSnapshot(room);

  const handleIncomingMessage = (
    rawData: Buffer | ArrayBuffer | Buffer[],
    isBinary: boolean
  ) => {
    const p = room.participants.get(participant.id);
    if (!p || room.status === 'ENDED') return;

    // Fast synchronous burst limiter preserves Yjs binary frame order
    const msgRate = consumeRateLimitSlot(
      `ws-msg:${room.id}:${participant.id}`,
      5000,
      env.WS_MSG_BURST_MAX
    );
    if (!msgRate.allowed) {
      return;
    }

    // Secondary cross-instance distributed Redis rate limit check
    void consumeDistributedRateLimit(
      `ws-msg-dist:${room.id}:${participant.id}`,
      10_000,
      env.WS_MSG_BURST_MAX * 2
    ).then((dist) => {
      if (!dist.allowed && ws.readyState === 1) {
        sendJson(ws, {
          type: 'HOST_NOTICE',
          level: 'warning',
          message: 'Too many messages sent. Slow down briefly.',
        });
      }
    });

    if (isBinary) {
      const buf =
        rawData instanceof Buffer
          ? new Uint8Array(rawData)
          : new Uint8Array(rawData as ArrayBuffer);
      if (buf.byteLength < 2 || buf.byteLength > env.MAX_WS_PAYLOAD_BYTES) return;
      const channel = buf[0];
      const payloadBytes = buf.subarray(1);

      if (channel === CH_DOC_SYNC) {
        if (containsYjsMutations(payloadBytes)) {
          if (!effectiveCanEditDoc(room, p)) {
            sendJson(ws, {
              type: 'HOST_NOTICE',
              level: 'warning',
              message: 'Document editing is locked.',
            });
            const revertEnc = encoding.createEncoder();
            encoding.writeUint8(revertEnc, CH_DOC_SYNC);
            syncProtocol.writeSyncStep2(revertEnc, room.docYdoc);
            ws.send(encoding.toUint8Array(revertEnc));
            return;
          }
          if (exceedsYjsDocLimit(room.docYdoc, payloadBytes)) {
            sendJson(ws, {
              type: 'HOST_NOTICE',
              level: 'warning',
              message: 'Document reached maximum allowed size.',
            });
            return;
          }
        }
        const decoder = decoding.createDecoder(payloadBytes);
        const encoder = encoding.createEncoder();
        encoding.writeUint8(encoder, CH_DOC_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, room.docYdoc, p.id);
        if (encoding.length(encoder) > 1) {
          ws.send(encoding.toUint8Array(encoder));
        }
        return;
      }

      if (channel === CH_SLIDES_SYNC) {
        if (containsYjsMutations(payloadBytes)) {
          if (!effectiveCanEditSlides(room, p)) {
            sendJson(ws, {
              type: 'HOST_NOTICE',
              level: 'warning',
              message: 'Slides editing is locked.',
            });
            const revertEnc = encoding.createEncoder();
            encoding.writeUint8(revertEnc, CH_SLIDES_SYNC);
            syncProtocol.writeSyncStep2(revertEnc, room.slidesYdoc);
            ws.send(encoding.toUint8Array(revertEnc));
            return;
          }
          if (exceedsYjsDocLimit(room.slidesYdoc, payloadBytes)) {
            sendJson(ws, {
              type: 'HOST_NOTICE',
              level: 'warning',
              message: 'Slide deck reached maximum allowed size.',
            });
            return;
          }
        }
        const decoder = decoding.createDecoder(payloadBytes);
        const encoder = encoding.createEncoder();
        encoding.writeUint8(encoder, CH_SLIDES_SYNC);
        syncProtocol.readSyncMessage(decoder, encoder, room.slidesYdoc, p.id);
        if (encoding.length(encoder) > 1) {
          ws.send(encoding.toUint8Array(encoder));
        }
        return;
      }

      if (channel === CH_DOC_AWARENESS) {
        if (payloadBytes.byteLength > MAX_AWARENESS_BYTES) return;
        const decoder = decoding.createDecoder(payloadBytes);
        awarenessProtocol.applyAwarenessUpdate(
          room.docAwareness,
          decoding.readVarUint8Array(decoder),
          conn
        );
        return;
      }

      if (channel === CH_SLIDES_AWARENESS) {
        if (payloadBytes.byteLength > MAX_AWARENESS_BYTES) return;
        const decoder = decoding.createDecoder(payloadBytes);
        awarenessProtocol.applyAwarenessUpdate(
          room.slidesAwareness,
          decoding.readVarUint8Array(decoder),
          conn
        );
      }
      return;
    }

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData.toString());
    } catch {
      return;
    }
    void handleJsonClientMessage(room, p, ws, msg);
  };

  cleanupEarlyListeners();
  ws.on('message', handleIncomingMessage);
  for (const frame of earlyFrames) {
    handleIncomingMessage(frame.data, frame.isBinary);
  }
  earlyFrames.length = 0;

  ws.on('close', () => {
    const activeConn = room.connections.get(participant.id);
    if (activeConn !== conn) return;
    room.connections.delete(participant.id);
    // Keep participant visible during a brief grace window so transient reconnects never remove them.
    clearPendingDisconnect(room, participant.id);
    const timer = setTimeout(() => {
      room.pendingDisconnectTimers.delete(participant.id);
      if (room.connections.has(participant.id)) return;
      disconnectParticipant(room, participant.id, conn);
    }, DISCONNECT_GRACE_MS);
    timer.unref?.();
    room.pendingDisconnectTimers.set(participant.id, timer);
  });
}

async function handleJsonClientMessage(
  room: RoomRuntime,
  actor: Participant,
  ws: WebSocket,
  msg: Record<string, unknown>
): Promise<void> {
  const type = String(msg.type ?? '');
  const sb = getPersistenceClient(room, actor.id);

  if (type === 'REFRESH_SUPABASE_TOKEN') {
    if (isGuestParticipant(actor)) return;
    const tok = String(msg.accessToken ?? '').trim();
    if (!tok) return;
    const verified = await verifySupabaseJwt(tok);
    if (!verified || verified.userId !== actor.authUserId) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'error',
        message: 'Rejected invalid session token refresh.',
      });
      return;
    }
    room.lastMemberToken = tok;
    room.memberTokens.set(actor.id, tok);
    return;
  }

  if (type === 'PING') {
    sendJson(ws, { type: 'PONG', ts: Date.now() });
    return;
  }

  if (type === 'SYNC_PARTICIPANTS') {
    const changed = await syncRoomParticipantsFromDb(room, sb);
    if (changed) {
      broadcastRoomSnapshot(room);
    }
    void publishRoomEvent(room.id, { eventType: 'PARTICIPANTS_SYNC_REQUEST' });
    return;
  }

  if (type === 'LEAVE_MEETING') {
    disconnectParticipant(room, actor.id, undefined, { explicitLeave: true });
    ws.close(1000, 'Left meeting');
    return;
  }

  if (type === 'VOICE_STATE') {
    const wantsUnmute = msg.isMuted === false;
    const allowedSpeak = effectiveCanSpeak(room, actor);
    if (wantsUnmute && !allowedSpeak) {
      actor.isMuted = true;
      actor.isSpeaking = false;
      actor.audioLevel = 0;
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: actor.forceMuted
          ? 'Muted by host.'
          : 'Self-unmute is disabled. Raise hand for mic access.',
      });
      broadcastRoomSnapshot(room);
      return;
    }

    actor.isMuted = Boolean(msg.isMuted);
    actor.isSpeaking = !actor.isMuted && Boolean(msg.isSpeaking);
    actor.audioLevel = actor.isMuted ? 0 : Math.min(100, Math.max(0, Number(msg.audioLevel ?? 0)));

    for (const other of room.connections.values()) {
      sendJson(other.ws, {
        type: 'PARTICIPANT_VOICE',
        userId: actor.id,
        isMuted: actor.isMuted,
        isSpeaking: actor.isSpeaking,
        audioLevel: actor.audioLevel,
      });
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload: {
        type: 'PARTICIPANT_VOICE',
        userId: actor.id,
        isMuted: actor.isMuted,
        isSpeaking: actor.isSpeaking,
        audioLevel: actor.audioLevel,
      },
    });
    return;
  }

  if (type === 'CAMERA_STATE') {
    if (room.status === 'ENDED') return;
    actor.isVideoOn = Boolean(msg.isVideoOn);
    const payload = {
      type: 'PARTICIPANT_CAMERA',
      userId: actor.id,
      isVideoOn: actor.isVideoOn,
    };
    for (const other of room.connections.values()) {
      sendJson(other.ws, payload);
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload,
    });
    return;
  }

  if (type === 'RAISE_HAND') {
    const raised = Boolean(msg.raised);
    actor.handRaised = raised;
    actor.handRaisedAt = raised ? Date.now() : null;
    if (raised) recordAudit(room, actor.name, 'HAND_RAISED', 'Requested mic', actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'WEBRTC_SIGNAL') {
    const targetUserId = String(msg.targetUserId ?? '');
    if (!targetUserId || targetUserId === actor.id) return;
    const signal = msg.signal as Record<string, unknown> | undefined;
    if (!signal || typeof signal !== 'object') return;
    const sigType = String(signal.type ?? '');
    if (!['offer', 'answer', 'ice', 'request-offer'].includes(sigType)) return;
    const serializedLen = JSON.stringify(signal).length;
    if (serializedLen > 64 * 1024) return;
    const targetConn = room.connections.get(targetUserId);
    if (targetConn) {
      sendJson(targetConn.ws, {
        type: 'WEBRTC_SIGNAL',
        fromUserId: actor.id,
        signal,
      });
    }
    return;
  }

  if (type === 'PRESENTER_NAV') {
    const canDrive =
      effectiveCanUseTools(room, actor) &&
      (isHostOrCoHost(actor.role) || actor.id === room.presenter.presenterId);
    if (!canDrive) return;

    if (msg.activeWorkspace === 'slides' || msg.activeWorkspace === 'doc') {
      room.presenter.activeWorkspace = msg.activeWorkspace;
    }
    if (typeof msg.activeSlideIndex === 'number' && msg.activeSlideIndex >= 0) {
      room.presenter.activeSlideIndex = msg.activeSlideIndex;
    }
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { presenter: room.presenter })
      );
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'SHARE_FILE_VIEW') {
    if (room.status === 'ENDED') return;
    if (msg.active === false) {
      const stopWorkspace: WorkspaceTab =
        msg.activeWorkspace === 'doc' || msg.activeWorkspace === 'slides'
          ? msg.activeWorkspace
          : room.presenter.activeWorkspace;
      const canStop =
        isFileController(room, actor, stopWorkspace) || isHostOrCoHost(actor.role);
      if (!canStop) return;

      releaseFileController(room.presenter, stopWorkspace);
      room.presenter.syncVersion += 1;
      for (const [cid, pending] of Array.from(room.pendingFileChanges.entries())) {
        if (pending.workspace !== stopWorkspace) continue;
        room.pendingFileChanges.delete(cid);
        const authorConn = room.connections.get(pending.authorId);
        if (authorConn) {
          sendJson(authorConn.ws, {
            type: 'HOST_NOTICE',
            level: 'warning',
            message: 'File sharing stopped before your pending change was reviewed.',
          });
        }
      }
      if (sb) {
        void trackRoomWrite(
          room,
          updateRoomGovernance(sb, room.id, { presenter: room.presenter })
        );
      }
      void syncActiveFileState(room, stopWorkspace, sb ?? undefined);

      const stopPayload = {
        type: 'FILE_SHARE_STOPPED',
        presenter: { ...room.presenter },
        stoppedById: actor.id,
        stoppedBy: actor.name,
      };
      for (const conn of room.connections.values()) {
        sendJson(conn.ws, stopPayload);
      }
      void publishRoomEvent(room.id, {
        eventType: 'BROADCAST_JSON',
        payload: stopPayload,
      });
      recordAudit(
        room,
        actor.name,
        'STOPPED_FILE_VIEW',
        stopWorkspace === 'doc'
          ? 'Word document (controller released)'
          : 'Slides (controller released)',
        actor.authUserId,
        sb ?? undefined
      );
      broadcastRoomSnapshot(room);
      return;
    }

    if (!effectiveCanUseTools(room, actor)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Tools access restricted by host.',
      });
      return;
    }

    const workspace: WorkspaceTab = msg.activeWorkspace === 'doc' ? 'doc' : 'slides';
    const rawSlideIdx = Number(msg.activeSlideIndex ?? 0);
    const slideIndex = Number.isFinite(rawSlideIdx) && rawSlideIdx >= 0 ? Math.floor(rawSlideIdx) : 0;

    // Strictly one Controller per file (Word and Slides each have their own single Controller).
    const existingController = getFileController(room.presenter, workspace);
    const hasExistingController = Boolean(existingController);
    if (hasExistingController && !isFileController(room, actor, workspace)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: `${existingController?.controllerName || 'Another participant'} is already the Controller for this ${workspace === 'doc' ? 'Word document' : 'slide deck'}.`,
      });
      return;
    }

    const prevControllers = { ...(room.presenter.fileControllers ?? {}) };
    // Preserve any legacy active-workspace controller when migrating to per-file map
    if (!room.presenter.fileControllers) {
      const legacy = getFileController(room.presenter, room.presenter.activeWorkspace);
      if (legacy) prevControllers[room.presenter.activeWorkspace] = legacy;
    }
    const nextControllerInfo: FileControllerInfo = {
      controllerId: actor.id,
      controllerAuthUserId: hasExistingController && existingController?.controllerAuthUserId
        ? existingController.controllerAuthUserId
        : actor.authUserId,
      controllerName: actor.name,
    };
    prevControllers[workspace] = nextControllerInfo;

    const existingSettings = getFileShareSettings(room.presenter, workspace);
    const nextSettings =
      msg.shareSettings !== undefined
        ? sanitizeShareSettings(msg.shareSettings)
        : existingSettings;
    const prevSettingsMap = { ...(room.presenter.fileShareSettings ?? {}) };
    prevSettingsMap[workspace] = nextSettings;

    room.presenter.fileControllers = prevControllers;
    room.presenter.fileShareSettings = prevSettingsMap;
    room.presenter.controllerId = nextControllerInfo.controllerId;
    room.presenter.controllerAuthUserId = nextControllerInfo.controllerAuthUserId;
    room.presenter.controllerName = nextControllerInfo.controllerName;
    room.presenter.presenterId = actor.id;
    room.presenter.activeWorkspace = workspace;
    room.presenter.activeSlideIndex =
      workspace === 'slides' ? slideIndex : room.presenter.activeSlideIndex;
    room.presenter.isSharing = true;
    room.presenter.shareSettings = nextSettings;
    room.presenter.syncVersion += 1;

    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { presenter: room.presenter })
      );
    }
    void trackRoomWrite(room, syncActiveFileState(room, workspace, sb ?? undefined));

    const payload = {
      type: 'FORCE_FOLLOW_SYNC',
      presenter: { ...room.presenter },
      sharedBy: actor.name,
    };
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, payload);
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload,
    });
    recordAudit(
      room,
      actor.name,
      hasExistingController ? 'SHARED_FILE_VIEW' : 'CONTROLLER_ASSIGNED',
      workspace === 'doc' ? 'Word document' : `Slide #${slideIndex + 1}`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'UPDATE_SHARE_SETTINGS') {
    if (room.status === 'ENDED') return;
    const workspace: WorkspaceTab =
      msg.workspace === 'doc' || msg.workspace === 'slides'
        ? msg.workspace
        : room.presenter.activeWorkspace;
    if (!isFileController(room, actor, workspace)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Only the Controller of this file can change its collaboration permissions.',
      });
      return;
    }

    const nextSettings = sanitizeShareSettings(msg.shareSettings);
    room.presenter.fileShareSettings = {
      ...(room.presenter.fileShareSettings ?? {}),
      [workspace]: nextSettings,
    };
    if (room.presenter.activeWorkspace === workspace) {
      room.presenter.shareSettings = nextSettings;
    }
    room.presenter.syncVersion += 1;
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { presenter: room.presenter })
      );
    }
    void trackRoomWrite(room, syncActiveFileState(room, workspace, sb ?? undefined));
    recordAudit(
      room,
      actor.name,
      'UPDATED_SHARE_SETTINGS',
      `${workspace}: mode=${nextSettings.editMode}, approval=${nextSettings.requireApproval ? 'on' : 'off'}`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'CREATE_MEETING_FILE') {
    if (room.status === 'ENDED') return;
    if (isGuestParticipant(actor)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Sign in to create saved meeting files.',
      });
      return;
    }
    if (!effectiveCanUseTools(room, actor)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Tools access restricted by host.',
      });
      return;
    }
    const workspace: WorkspaceTab = msg.workspace === 'doc' ? 'doc' : 'slides';
    if (
      (workspace === 'doc' && room.policies.docLocked && !isHostOrCoHost(actor.role)) ||
      (workspace === 'slides' && room.policies.slidesLocked && !isHostOrCoHost(actor.role))
    ) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: `${workspace === 'doc' ? 'Word documents' : 'Slide decks'} are locked by the host.`,
      });
      return;
    }
    const rawTitle = typeof msg.title === 'string' ? msg.title.trim() : '';
    const existingCount = Array.from(room.files.values()).filter(
      (f) => f.workspace === workspace
    ).length;
    const title = (
      rawTitle ||
      (workspace === 'doc'
        ? `Document ${existingCount + 1}`
        : `Presentation ${existingCount + 1}`)
    ).slice(0, 100);
    const createdDefaults = ensureDefaultMeetingFiles(room);
    if (sb) {
      for (const def of createdDefaults) {
        await upsertMeetingFile(sb, def);
      }
    }
    const now = Date.now();
    const shareSettings: SharedFileEditSettings = {
      editMode: 'all',
      allowedEditorIds: [],
      requireApproval: true,
      autoApprovedEditorIds: [],
    };
    const newRecord: DbMeetingFileRecord = {
      id: `file-${crypto.randomUUID().slice(0, 10)}`,
      roomId: room.id,
      workspace,
      title,
      ownerId: actor.id,
      ownerAuthUserId: actor.authUserId,
      ownerName: actor.name,
      controllerId: actor.id,
      controllerAuthUserId: actor.authUserId,
      controllerName: actor.name,
      shareSettings,
      stateBytes: createBlankFileState(workspace, title),
      createdAt: now,
      updatedAt: now,
    };
    room.files.set(newRecord.id, newRecord);
    if (sb) await upsertMeetingFile(sb, newRecord);
    await activateMeetingFile(room, newRecord, sb ?? undefined);
    void publishRoomEvent(room.id, { eventType: 'MEETING_FILES_UPDATED' });
    sendJson(ws, {
      type: 'ACTIVE_FILE_OPENED',
      workspace,
      fileId: newRecord.id,
      title: newRecord.title,
    });
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, {
        type: 'HOST_NOTICE',
        level: 'info',
        message: `${actor.name} created "${newRecord.title}" in Files.`,
      });
    }
    recordAudit(
      room,
      actor.name,
      'CREATED_MEETING_FILE',
      `${workspace}: ${newRecord.title}`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'OPEN_MEETING_FILE') {
    if (room.status === 'ENDED') return;
    if (!effectiveCanUseTools(room, actor)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Tools access restricted by host.',
      });
      return;
    }
    const fileId = typeof msg.fileId === 'string' ? msg.fileId.trim() : '';
    if (!fileId) return;
    let fileRecord = room.files.get(fileId);
    if (!fileRecord && sb) {
      const dbFiles = await loadMeetingFiles(sb, room.id);
      for (const f of dbFiles) room.files.set(f.id, f);
      fileRecord = room.files.get(fileId);
    }
    if (!fileRecord) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'That file could not be found.',
      });
      return;
    }
    await activateMeetingFile(room, fileRecord, sb ?? undefined);
    sendJson(ws, {
      type: 'ACTIVE_FILE_OPENED',
      workspace: fileRecord.workspace,
      fileId: fileRecord.id,
      title: fileRecord.title,
    });
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'RENAME_MEETING_FILE') {
    if (room.status === 'ENDED') return;
    if (isGuestParticipant(actor)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Sign in to rename saved meeting files.',
      });
      return;
    }
    const fileId = typeof msg.fileId === 'string' ? msg.fileId.trim() : '';
    const nextTitle = typeof msg.title === 'string' ? msg.title.trim().slice(0, 100) : '';
    if (!fileId || !nextTitle) return;
    const fileRecord = room.files.get(fileId);
    if (!fileRecord) return;
    const canManage =
      isHostOrCoHost(actor.role) ||
      fileRecord.ownerId === actor.id ||
      (Boolean(actor.authUserId) && fileRecord.ownerAuthUserId === actor.authUserId) ||
      fileRecord.controllerId === actor.id ||
      (Boolean(actor.authUserId) && fileRecord.controllerAuthUserId === actor.authUserId);
    if (!canManage) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Only the file creator, Controller, or host can rename this file.',
      });
      return;
    }
    fileRecord.title = nextTitle;
    fileRecord.updatedAt = Date.now();
    if (sb) await upsertMeetingFile(sb, fileRecord);
    void publishRoomEvent(room.id, { eventType: 'MEETING_FILES_UPDATED' });
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'DELETE_MEETING_FILE') {
    if (room.status === 'ENDED') return;
    if (isGuestParticipant(actor)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Sign in to delete saved meeting files.',
      });
      return;
    }
    const fileId = typeof msg.fileId === 'string' ? msg.fileId.trim() : '';
    if (!fileId) return;
    const fileRecord = room.files.get(fileId);
    if (!fileRecord) return;
    const canDelete =
      isHostOrCoHost(actor.role) ||
      fileRecord.ownerId === actor.id ||
      (Boolean(actor.authUserId) && fileRecord.ownerAuthUserId === actor.authUserId);
    if (!canDelete) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Only the file creator or host can delete this file.',
      });
      return;
    }
    const siblings = Array.from(room.files.values()).filter(
      (f) => f.workspace === fileRecord.workspace && f.id !== fileRecord.id
    );
    if (siblings.length === 0) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: `At least one ${fileRecord.workspace === 'doc' ? 'Word' : 'Slides'} file must remain in this meeting.`,
      });
      return;
    }
    room.files.delete(fileRecord.id);
    if (getActiveFileId(room, fileRecord.workspace) === fileRecord.id) {
      await activateMeetingFile(room, siblings[0], sb ?? undefined);
    }
    if (sb) await deleteMeetingFileById(sb, room.id, fileRecord.id);
    void publishRoomEvent(room.id, { eventType: 'MEETING_FILES_UPDATED' });
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'PROPOSE_FILE_CHANGE') {
    if (room.status === 'ENDED') return;
    const workspace: WorkspaceTab = msg.workspace === 'doc' ? 'doc' : 'slides';
    if (!canProposeFileChange(room, actor, workspace)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'You do not have permission to request changes to this file.',
      });
      return;
    }
    if (room.pendingFileChanges.size >= MAX_PENDING_FILE_CHANGES) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Pending approval queue is full. Wait for the Controller to review existing requests.',
      });
      return;
    }
    const updateBase64 = typeof msg.updateBase64 === 'string' ? msg.updateBase64.trim() : '';
    if (!updateBase64) return;
    const updateBytes = Buffer.from(updateBase64, 'base64');
    if (updateBytes.byteLength === 0 || updateBytes.byteLength > MAX_PENDING_CHANGE_BYTES) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Proposed change is empty or exceeds the 512 KB limit.',
      });
      return;
    }

    const targetDoc = workspace === 'doc' ? room.docYdoc : room.slidesYdoc;
    if (exceedsYjsDocLimit(targetDoc, updateBytes)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Proposed change exceeds the document size limit.',
      });
      return;
    }

    // Validate the Yjs update merges cleanly on an isolated clone before queueing it
    try {
      const probe = new Y.Doc();
      Y.applyUpdate(probe, Y.encodeStateAsUpdate(targetDoc));
      Y.applyUpdate(probe, updateBytes);
      probe.destroy();
    } catch {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Could not read proposed change update.',
      });
      return;
    }

    const summary =
      typeof msg.summary === 'string' && msg.summary.trim()
        ? msg.summary.trim().slice(0, 140)
        : workspace === 'doc'
          ? 'Requested document edit'
          : 'Requested slide edit';

    const currentVersion = getCurrentCommitVersion(room, workspace);
    const rawBaseVersion = Number(msg.baseVersion);
    const baseVersion =
      Number.isFinite(rawBaseVersion) && rawBaseVersion >= 0
        ? Math.floor(rawBaseVersion)
        : currentVersion;

    const changeId = `chg-${crypto.randomUUID().slice(0, 8)}`;
    const hasConflict = baseVersion < currentVersion;
    const record: PendingFileChangeRecord = {
      id: changeId,
      fileId: getActiveFileId(room, workspace),
      workspace,
      authorId: actor.id,
      authorName: actor.name,
      summary,
      createdAt: Date.now(),
      baseVersion,
      hasConflict,
      updateBytes: new Uint8Array(updateBytes),
    };
    room.pendingFileChanges.set(changeId, record);

    const controllerConn = findControllerConnection(room, workspace);
    if (controllerConn) {
      const { updateBytes: _omit, ...meta } = record;
      sendJson(controllerConn.ws, {
        type: 'PERMISSION_REQUESTED',
        request: meta,
      });
    }
    sendJson(ws, {
      type: 'HOST_NOTICE',
      level: 'info',
      message: 'Permission request sent to the Controller.',
    });
    recordAudit(room, actor.name, 'PROPOSED_FILE_CHANGE', summary, actor.authUserId, sb ?? undefined);
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'REVIEW_FILE_CHANGE') {
    if (room.status === 'ENDED') return;
    const changeId = typeof msg.changeId === 'string' ? msg.changeId : '';
    const decision = msg.decision === 'approve' ? 'approve' : 'reject';
    const alwaysAllow = Boolean(msg.alwaysAllow);
    const alwaysAsk = Boolean(msg.alwaysAsk);
    const record = room.pendingFileChanges.get(changeId);
    if (!record) return;

    if (!isFileController(room, actor, record.workspace)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Only the Controller of this file can approve or reject changes.',
      });
      return;
    }

    room.pendingFileChanges.delete(changeId);
    const authorConn = room.connections.get(record.authorId);

    const updateAuthorAskPreference = () => {
      const wsSettings = getFileShareSettings(room.presenter, record.workspace);
      const author = room.participants.get(record.authorId);
      const currentAuto = wsSettings.autoApprovedEditorIds ?? [];
      let nextWsSettings: SharedFileEditSettings | null = null;
      if (alwaysAsk) {
        nextWsSettings = {
          ...wsSettings,
          requireApproval: true,
          autoApprovedEditorIds: currentAuto.filter(
            (id) => id !== record.authorId && (!author?.authUserId || id !== author.authUserId)
          ),
        };
      } else if (alwaysAllow && !currentAuto.includes(record.authorId)) {
        nextWsSettings = {
          ...wsSettings,
          autoApprovedEditorIds: [...currentAuto, record.authorId],
        };
      }
      if (nextWsSettings) {
        room.presenter.fileShareSettings = {
          ...(room.presenter.fileShareSettings ?? {}),
          [record.workspace]: nextWsSettings,
        };
        if (room.presenter.activeWorkspace === record.workspace) {
          room.presenter.shareSettings = nextWsSettings;
        }
        room.presenter.syncVersion += 1;
        if (sb) {
          void trackRoomWrite(
            room,
            updateRoomGovernance(sb, room.id, { presenter: room.presenter })
          );
        }
      }
    };

    if (decision === 'approve') {
      const targetFileId = record.fileId;
      const activeId = getActiveFileId(room, record.workspace);
      const isTargetActive = !targetFileId || targetFileId === activeId;
      const targetDoc = record.workspace === 'doc' ? room.docYdoc : room.slidesYdoc;
      const storedFile = targetFileId ? room.files.get(targetFileId) : undefined;
      const prevStateBytes = isTargetActive
        ? Y.encodeStateAsUpdate(targetDoc)
        : (storedFile?.stateBytes ?? new Uint8Array());
      try {
        if (isTargetActive) {
          Y.applyUpdate(targetDoc, record.updateBytes, 'approval');
        } else if (storedFile) {
          const offDoc = new Y.Doc();
          try {
            if (storedFile.stateBytes.byteLength > 0) {
              Y.applyUpdate(offDoc, storedFile.stateBytes);
            }
            Y.applyUpdate(offDoc, record.updateBytes);
            storedFile.stateBytes = Y.encodeStateAsUpdate(offDoc);
            storedFile.updatedAt = Date.now();
            if (sb) {
              if (!room.dirtyFileIds) room.dirtyFileIds = new Set();
              room.dirtyFileIds.add(storedFile.id);
              void trackRoomWrite(
                room,
                upsertMeetingFile(sb, storedFile).then((ok) => {
                  if (ok) {
                    room.dirtyFileIds?.delete(storedFile.id);
                  } else {
                    scheduleRoomSave(room, 3_000);
                  }
                })
              );
            }
          } finally {
            offDoc.destroy();
          }
        }
        bumpCommitVersion(room, record.workspace);
        room.commitHistory.push({
          id: `cmt-${crypto.randomUUID().slice(0, 8)}`,
          fileId: targetFileId,
          workspace: record.workspace,
          authorName: record.authorName,
          summary: record.summary,
          createdAt: Date.now(),
          prevStateBytes,
        });
        if (room.commitHistory.length > MAX_COMMIT_HISTORY) {
          room.commitHistory.splice(0, room.commitHistory.length - MAX_COMMIT_HISTORY);
        }
        updateAuthorAskPreference();
        if (sb) {
          void trackRoomWrite(
            room,
            updateRoomGovernance(sb, room.id, { presenter: room.presenter })
          );
        }

        recordAudit(
          room,
          actor.name,
          'APPROVED_FILE_CHANGE',
          `${record.authorName}: ${record.summary}${alwaysAsk ? ' (always ask)' : alwaysAllow ? ' (auto-approve)' : ''}`,
          actor.authUserId,
          sb ?? undefined
        );
        if (authorConn) {
          sendJson(authorConn.ws, {
            type: 'FILE_CHANGE_RESOLVED',
            workspace: record.workspace,
            decision: 'approve',
            summary: record.summary,
          });
          sendJson(authorConn.ws, {
            type: 'HOST_NOTICE',
            level: 'info',
            message: `${actor.name} approved your change: "${record.summary}"`,
          });
        }
        sendJson(ws, {
          type: 'HOST_NOTICE',
          level: 'info',
          message: `Approved and synced ${record.authorName}'s change to everyone.`,
        });
      } catch {
        sendJson(ws, {
          type: 'HOST_NOTICE',
          level: 'error',
          message: 'Failed to apply approved change to the document.',
        });
      }
    } else {
      updateAuthorAskPreference();
      recordAudit(
        room,
        actor.name,
        'REJECTED_FILE_CHANGE',
        `${record.authorName}: ${record.summary}${alwaysAsk ? ' (always ask)' : ''}`,
        actor.authUserId,
        sb ?? undefined
      );
      if (authorConn) {
        sendJson(authorConn.ws, {
          type: 'FILE_CHANGE_RESOLVED',
          workspace: record.workspace,
          decision: 'reject',
          summary: record.summary,
        });
        sendJson(authorConn.ws, {
          type: 'HOST_NOTICE',
          level: 'warning',
          message: `${actor.name} rejected your change: "${record.summary}"`,
        });
      }
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'UNDO_LAST_COMMIT') {
    if (room.status === 'ENDED') return;
    const workspace: WorkspaceTab = msg.workspace === 'doc' ? 'doc' : 'slides';
    if (!isFileController(room, actor, workspace)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Only the Controller of this file can undo committed changes.',
      });
      return;
    }
    let idx = -1;
    for (let i = room.commitHistory.length - 1; i >= 0; i -= 1) {
      if (room.commitHistory[i].workspace === workspace) {
        idx = i;
        break;
      }
    }
    if (idx === -1) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'No committed changes available to undo.',
      });
      return;
    }

    const [entry] = room.commitHistory.splice(idx, 1);
    const targetDoc = workspace === 'doc' ? room.docYdoc : room.slidesYdoc;
    try {
      revertYDocToSnapshot(targetDoc, workspace, entry.prevStateBytes);
      bumpCommitVersion(room, workspace);
      if (sb) {
        void trackRoomWrite(
          room,
          updateRoomGovernance(sb, room.id, { presenter: room.presenter })
        );
      }
      recordAudit(
        room,
        actor.name,
        'UNDID_FILE_CHANGE',
        `${entry.authorName}: ${entry.summary}`,
        actor.authUserId,
        sb ?? undefined
      );
      const notice = {
        type: 'HOST_NOTICE',
        level: 'info',
        message: `${actor.name} reverted the latest committed change (${entry.summary}).`,
      };
      for (const conn of room.connections.values()) {
        sendJson(conn.ws, notice);
      }
      broadcastRoomSnapshot(room);
    } catch {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'error',
        message: 'Unable to revert the previous document state.',
      });
    }
    return;
  }

  if (type === 'LASER_POINTER') {
    if (!effectiveCanEditSlides(room, actor) && actor.id !== room.presenter.presenterId) return;
    for (const [uid, conn] of room.connections.entries()) {
      if (uid !== actor.id) {
        sendJson(conn.ws, {
          type: 'LASER_POINTER',
          userId: actor.id,
          name: actor.name,
          color: actor.color,
          slideIndex: Number(msg.slideIndex ?? 0),
          x: Number(msg.x ?? 0),
          y: Number(msg.y ?? 0),
          active: Boolean(msg.active),
        });
      }
    }
    return;
  }

  if (type === 'CHAT_SEND') {
    const content = String(msg.content ?? '').trim();
    if (!content) return;
    const isDecision =
      Boolean(msg.isDecision) && (isHostOrCoHost(actor.role) || actor.role === 'EDITOR');
    const chatMsg: ChatMessage = {
      id: `msg-${crypto.randomUUID().slice(0, 8)}`,
      roomId: room.id,
      senderId: actor.id,
      senderName: actor.name,
      senderRole: actor.role,
      content: content.slice(0, 1500),
      isDecision,
      createdAt: Date.now(),
    };
    room.chat.push(chatMsg);
    if (sb && !isGuestParticipant(actor)) {
      void trackRoomWrite(room, insertChatMessage(sb, chatMsg, actor.authUserId));
    }
    if (isDecision) {
      recordAudit(room, actor.name, 'DECISION_RECORDED', content.slice(0, 80), actor.authUserId);
    }
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, { type: 'CHAT_MESSAGE', message: chatMsg });
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload: { type: 'CHAT_MESSAGE', message: chatMsg },
    });
    if (isDecision) broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'CHAT_TOGGLE_DECISION') {
    if (!isHostOrCoHost(actor.role)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Host or Co-Host required.',
      });
      return;
    }
    const messageId = String(msg.messageId ?? '');
    const isDecision = Boolean(msg.isDecision);
    const target = room.chat.find((m) => m.id === messageId);
    if (!target) return;
    target.isDecision = isDecision;
    if (sb) {
      void trackRoomWrite(room, toggleMessageDecision(sb, messageId, room.id, isDecision));
    }
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, { type: 'CHAT_UPDATED', messageId, isDecision });
    }
    return;
  }

  if (type === 'REACTION') {
    const emoji = String(msg.emoji ?? '').trim().slice(0, 12);
    if (!emoji) return;
    const reaction = {
      id: `rx-${crypto.randomUUID().slice(0, 8)}`,
      userId: actor.id,
      userName: actor.name,
      emoji,
      createdAt: Date.now(),
    };
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, { type: 'REACTION', reaction });
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload: { type: 'REACTION', reaction },
    });
    return;
  }

  if (type === 'CAPTION_LINE') {
    const text = String(msg.text ?? '').trim().slice(0, 500);
    if (!text) return;
    const caption = {
      id: `cap-${crypto.randomUUID().slice(0, 8)}`,
      userId: actor.id,
      userName: actor.name,
      text,
      sourceLang: String(msg.sourceLang ?? 'en-US').slice(0, 20),
      createdAt: Date.now(),
    };
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, { type: 'CAPTION_LINE', caption });
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload: { type: 'CAPTION_LINE', caption },
    });
    return;
  }

  if (type === 'SCREEN_SHARE_STATE') {
    const allowedToShare =
      isHostOrCoHost(actor.role) ||
      actor.role === 'PRESENTER' ||
      (actor.role === 'EDITOR' && effectiveCanUseTools(room, actor));
    if (!allowedToShare) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'You do not have permission to share your screen.',
      });
      return;
    }
    const active = Boolean(msg.active);
    const payload = {
      type: 'SCREEN_SHARE_STATE',
      userId: actor.id,
      userName: actor.name,
      active,
    };
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, payload);
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload,
    });
    return;
  }

  if (type === 'REPORT_ABUSE') {
    const targetName = String(msg.targetName ?? 'Unspecified participant').trim().slice(0, 80);
    const reason = String(msg.reason ?? 'Policy violation').trim().slice(0, 300);
    recordAudit(
      room,
      actor.name,
      'REPORT_ABUSE',
      `${targetName}: ${reason}`,
      actor.authUserId,
      sb ?? undefined
    );
    sendJson(ws, {
      type: 'HOST_NOTICE',
      level: 'info',
      message: 'Abuse report recorded for host review.',
    });
    for (const [uid, conn] of room.connections.entries()) {
      const p = room.participants.get(uid);
      if (uid !== actor.id && p && isHostOrCoHost(p.role)) {
        sendJson(conn.ws, {
          type: 'HOST_NOTICE',
          level: 'warning',
          message: `Abuse report submitted by ${actor.name} regarding ${targetName}.`,
        });
      }
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (type === 'HOST_ACTION') {
    await handleHostAction(room, actor, ws, msg);
  }
}

async function handleHostAction(
  room: RoomRuntime,
  actor: Participant,
  ws: WebSocket,
  msg: Record<string, unknown>
): Promise<void> {
  if (!isHostOrCoHost(actor.role)) {
    sendJson(ws, {
      type: 'HOST_NOTICE',
      level: 'error',
      message: 'Host privileges required.',
    });
    return;
  }

  const sb = getPersistenceClient(room, actor.id);
  const action = String(msg.action ?? '');

  if (action === 'UPDATE_POLICIES') {
    const patch = (msg.policies ?? {}) as Partial<RoomPolicies>;
    const updated: RoomPolicies = {
      ...room.policies,
      ...(typeof patch.waitingRoomEnabled === 'boolean'
        ? { waitingRoomEnabled: patch.waitingRoomEnabled }
        : {}),
      ...(typeof patch.isLocked === 'boolean' ? { isLocked: patch.isLocked } : {}),
      ...(typeof patch.allowSelfUnmute === 'boolean'
        ? { allowSelfUnmute: patch.allowSelfUnmute }
        : {}),
      ...(typeof patch.docLocked === 'boolean' ? { docLocked: patch.docLocked } : {}),
      ...(typeof patch.slidesLocked === 'boolean' ? { slidesLocked: patch.slidesLocked } : {}),
      ...(typeof patch.lockFreeRoam === 'boolean' ? { lockFreeRoam: patch.lockFreeRoam } : {}),
      ...(typeof patch.priorityAudioDucking === 'boolean'
        ? { priorityAudioDucking: patch.priorityAudioDucking }
        : {}),
      ...(typeof patch.allowParticipantTools === 'boolean'
        ? { allowParticipantTools: patch.allowParticipantTools }
        : {}),
    };
    room.policies = updated;
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { policies: updated })
      );
    }

    if (patch.allowSelfUnmute === false) {
      for (const p of room.participants.values()) {
        if (!effectiveCanSpeak(room, p)) {
          p.isMuted = true;
          p.isSpeaking = false;
          p.audioLevel = 0;
        }
      }
    }

    if (typeof patch.isLocked === 'boolean') {
      const lockNotice = {
        type: 'HOST_NOTICE',
        level: patch.isLocked ? 'warning' : 'info',
        message: patch.isLocked
          ? 'Meeting locked by host — new participants cannot join.'
          : 'Meeting unlocked by host.',
      };
      for (const conn of room.connections.values()) {
        sendJson(conn.ws, lockNotice);
      }
      if (patch.isLocked) {
        for (const waitConn of room.waitingSockets.values()) {
          sendJson(waitConn.ws, {
            type: 'HOST_NOTICE',
            level: 'warning',
            message: 'Meeting is locked. Waiting for the host to admit you.',
          });
        }
      }
    }

    recordAudit(room, actor.name, 'POLICY_UPDATED', Object.keys(patch).join(', '), actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'SET_MEETING_DURATION') {
    const rawHours = msg.durationHours;
    const durationHours =
      rawHours === null || rawHours === undefined
        ? null
        : rawHours === 1 || rawHours === 2 || rawHours === 3
          ? (rawHours as 1 | 2 | 3)
          : undefined;
    if (durationHours === undefined) return;

    const scheduledEndAt =
      durationHours === null ? null : Date.now() + durationHours * 60 * 60 * 1000;

    room.policies = {
      ...room.policies,
      durationHours,
      scheduledEndAt,
    };
    scheduleDurationEndTimer(room);
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { policies: room.policies })
      );
    }

    const label = durationHours ? `${durationHours} hr limit` : 'Until ended';
    recordAudit(room, actor.name, 'DURATION_UPDATED', label, actor.authUserId, sb ?? undefined);
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, {
        type: 'HOST_NOTICE',
        level: 'info',
        message: durationHours
          ? `Host scheduled meeting end in ${durationHours} hour${durationHours > 1 ? 's' : ''}.`
          : 'Host removed the meeting time limit (runs until ended).',
      });
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'PARTICIPANT_TOOLS_ACCESS') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target || target.role === 'HOST') return;
    const allowed = typeof msg.allowed === 'boolean' ? msg.allowed : null;
    const key = target.authUserId || target.id;
    const nextOverrides: Record<string, boolean> = {
      ...(room.policies.toolsPermissionOverrides ?? {}),
    };
    if (allowed === null) {
      delete nextOverrides[key];
      delete nextOverrides[target.id];
    } else {
      nextOverrides[key] = allowed;
    }

    room.policies = {
      ...room.policies,
      toolsPermissionOverrides: nextOverrides,
    };
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { policies: room.policies })
      );
    }
    recordAudit(
      room,
      actor.name,
      'TOOLS_ACCESS_UPDATED',
      `${target.name}: ${allowed === null ? 'Default' : allowed ? 'Allowed' : 'Blocked'}`,
      actor.authUserId,
      sb ?? undefined
    );
    const conn = room.connections.get(target.id);
    if (conn) {
      sendJson(conn.ws, {
        type: 'HOST_NOTICE',
        level: allowed === false ? 'warning' : 'info',
        message:
          allowed === false
            ? 'Word & PPT tools access restricted by host.'
            : 'Word & PPT tools access allowed by host.',
      });
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'UPDATE_MEETING_INFO') {
    if (typeof msg.title === 'string' && msg.title.trim()) {
      room.title = msg.title.trim().slice(0, 120);
    }
    if (typeof msg.agenda === 'string') {
      room.agenda = msg.agenda.trim().slice(0, 500);
    }
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { title: room.title, agenda: room.agenda })
      );
    }
    recordAudit(room, actor.name, 'MEETING_UPDATED', room.title, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'MUTE_ALL') {
    let mutedCount = 0;
    for (const p of room.participants.values()) {
      if (p.id !== actor.id && p.role !== 'HOST') {
        p.isMuted = true;
        p.isSpeaking = false;
        p.audioLevel = 0;
        p.forceMuted = !room.policies.allowSelfUnmute;
        if (sb) void trackRoomWrite(room, upsertParticipant(sb, p));
        mutedCount += 1;
        const conn = room.connections.get(p.id);
        const forceMutePayload = {
          type: 'FORCE_MUTED',
          targetUserId: p.id,
          reason: `${actor.name} muted all participants.`,
        };
        if (conn) {
          sendJson(conn.ws, forceMutePayload);
          sendJson(conn.ws, {
            type: 'HOST_NOTICE',
            level: 'info',
            message: `${actor.name} muted all participants.`,
          });
        }
        void publishRoomEvent(room.id, {
          eventType: 'BROADCAST_JSON',
          payload: forceMutePayload,
        });
      }
    }
    recordAudit(room, actor.name, 'MUTE_ALL', `${mutedCount} participants`, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'PARTICIPANT_MUTE') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target || (target.role === 'HOST' && actor.role !== 'HOST')) return;
    const forceMuted = Boolean(msg.forceMuted);
    target.forceMuted = forceMuted;
    if (forceMuted) {
      target.isMuted = true;
      target.isSpeaking = false;
      target.audioLevel = 0;
    }
    if (sb) void trackRoomWrite(room, upsertParticipant(sb, target));
    recordAudit(
      room,
      actor.name,
      forceMuted ? 'FORCE_MUTED' : 'UNMUTE_ALLOWED',
      target.name,
      actor.authUserId
    );
    const conn = room.connections.get(target.id);
    if (forceMuted) {
      const forceMutePayload = {
        type: 'FORCE_MUTED',
        targetUserId: target.id,
        reason: 'Muted by host.',
      };
      if (conn) sendJson(conn.ws, forceMutePayload);
      void publishRoomEvent(room.id, {
        eventType: 'BROADCAST_JSON',
        payload: forceMutePayload,
      });
    }
    if (conn) {
      sendJson(conn.ws, {
        type: 'HOST_NOTICE',
        level: forceMuted ? 'warning' : 'info',
        message: forceMuted ? 'Muted by host.' : 'Microphone unmute restored by host.',
      });
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'PARTICIPANT_SPEAK_GRANT') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target) return;
    const canSpeak = Boolean(msg.canSpeak);
    target.canSpeak = canSpeak;
    target.forceMuted = !canSpeak;
    if (!canSpeak) {
      target.isMuted = true;
      target.isSpeaking = false;
      target.audioLevel = 0;
    } else {
      target.handRaised = false;
      target.handRaisedAt = null;
    }
    if (sb) void trackRoomWrite(room, upsertParticipant(sb, target));
    recordAudit(
      room,
      actor.name,
      canSpeak ? 'MIC_GRANTED' : 'MIC_REVOKED',
      target.name,
      actor.authUserId
    );
    const conn = room.connections.get(target.id);
    if (!canSpeak) {
      const forceMutePayload = {
        type: 'FORCE_MUTED',
        targetUserId: target.id,
        reason: 'Speaking permission revoked by host.',
      };
      if (conn) sendJson(conn.ws, forceMutePayload);
      void publishRoomEvent(room.id, {
        eventType: 'BROADCAST_JSON',
        payload: forceMutePayload,
      });
    }
    if (conn) {
      sendJson(conn.ws, {
        type: 'HOST_NOTICE',
        level: 'info',
        message: canSpeak ? 'Speaking permission granted.' : 'Speaking permission revoked.',
      });
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'APPROVE_HAND' || action === 'DISMISS_HAND') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target) return;
    target.handRaised = false;
    target.handRaisedAt = null;
    if (action === 'APPROVE_HAND') {
      target.canSpeak = true;
      target.forceMuted = false;
      if (sb) void upsertParticipant(sb, target);
      recordAudit(room, actor.name, 'APPROVED_HAND', target.name, actor.authUserId);
      const conn = room.connections.get(target.id);
      if (conn) {
        sendJson(conn.ws, {
          type: 'HOST_NOTICE',
          level: 'info',
          message: 'Hand approved — you may unmute.',
        });
      }
    } else {
      recordAudit(room, actor.name, 'DISMISSED_HAND', target.name, actor.authUserId);
    }
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'PARTICIPANT_ROLE') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    const newRole = String(msg.role ?? '') as Role;
    if (!target || !['CO_HOST', 'PRESENTER', 'EDITOR', 'VIEWER'].includes(newRole)) return;
    if (target.role === 'HOST') return;
    if (newRole === 'CO_HOST' && actor.role !== 'HOST') {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'error',
        message: 'Only primary Host can assign Co-Hosts.',
      });
      return;
    }
    if (newRole === 'CO_HOST' && isGuestParticipant(target)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Guests must sign in before being promoted to Co-Host.',
      });
      return;
    }
    target.role = newRole;
    if (newRole === 'VIEWER') {
      target.canEditDoc = false;
      target.canEditSlide = false;
    } else {
      target.canEditDoc = true;
      target.canEditSlide = true;
      target.canSpeak = true;
    }
    if (newRole === 'PRESENTER') {
      room.presenter.presenterId = target.id;
      if (sb) {
        void trackRoomWrite(
          room,
          updateRoomGovernance(sb, room.id, { presenter: room.presenter })
        );
      }
    }
    if (sb) void upsertParticipant(sb, target);
    recordAudit(room, actor.name, 'ROLE_CHANGED', `${target.name} -> ${newRole}`, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'PARTICIPANT_PERMISSIONS') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target || target.role === 'HOST') return;
    if (typeof msg.canEditDoc === 'boolean') target.canEditDoc = msg.canEditDoc;
    if (typeof msg.canEditSlide === 'boolean') target.canEditSlide = msg.canEditSlide;
    if (sb) void upsertParticipant(sb, target);
    recordAudit(
      room,
      actor.name,
      'PERMISSIONS_UPDATED',
      `${target.name} (Doc=${target.canEditDoc}, Slides=${target.canEditSlide})`,
      actor.authUserId
    );
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'TRANSFER_PRESENTER') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target) return;
    room.presenter.presenterId = target.id;
    room.presenter.syncVersion += 1;
    if (target.role === 'VIEWER') {
      target.role = 'PRESENTER';
      target.canEditSlide = true;
      target.canSpeak = true;
      if (sb) void upsertParticipant(sb, target);
    }
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { presenter: room.presenter })
      );
    }
    recordAudit(room, actor.name, 'PRESENTER_TRANSFERRED', target.name, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'TRANSFER_HOST') {
    if (actor.role !== 'HOST') return;
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target || target.id === actor.id) return;
    if (isGuestParticipant(target)) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: 'Host role cannot be transferred to a guest account.',
      });
      return;
    }
    actor.role = 'CO_HOST';
    target.role = 'HOST';
    target.canSpeak = true;
    target.forceMuted = false;
    target.canEditDoc = true;
    target.canEditSlide = true;
    room.hostId = target.id;
    room.hostAuthUserId = target.authUserId;
    if (sb) {
      await upsertParticipant(sb, actor);
      await upsertParticipant(sb, target);
      await updateRoomGovernance(sb, room.id, {
        hostId: target.id,
        hostAuthUserId: target.authUserId,
      });
    }
    recordAudit(room, actor.name, 'HOST_TRANSFERRED', target.name, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'KICK_PARTICIPANT') {
    const target = room.participants.get(String(msg.targetUserId ?? ''));
    if (!target || target.id === actor.id || target.role === 'HOST') return;
    if (target.role === 'CO_HOST' && actor.role !== 'HOST') return;

    const conn = room.connections.get(target.id);
    if (conn) {
      sendJson(conn.ws, {
        type: 'KICKED',
        reason: `Removed from meeting by ${actor.name}.`,
      });
      conn.ws.close(4003, 'Removed by host');
      room.connections.delete(target.id);
    }
    room.remoteOnline.delete(target.id);
    room.participants.delete(target.id);
    if (target.authUserId) {
      const existingBanned = room.policies.bannedUserIds ?? [];
      if (!existingBanned.includes(target.authUserId)) {
        room.policies = {
          ...room.policies,
          bannedUserIds: [...existingBanned, target.authUserId],
        };
        if (sb) {
          void trackRoomWrite(
            room,
            updateRoomGovernance(sb, room.id, { policies: room.policies })
          );
        }
      }
    }
    void publishRoomEvent(room.id, {
      eventType: 'PARTICIPANT_REMOVED',
      userId: target.id,
      reason: `Removed from meeting by ${actor.name}.`,
    });
    if (sb) void trackRoomWrite(room, deleteParticipant(sb, target.id));
    if (room.presenter.presenterId === target.id) {
      room.presenter.presenterId = room.hostId;
      if (sb) {
        void trackRoomWrite(
          room,
          updateRoomGovernance(sb, room.id, { presenter: room.presenter })
        );
      }
    }
    recordAudit(room, actor.name, 'PARTICIPANT_REMOVED', target.name, actor.authUserId);
    broadcastRoomSnapshot(room);
    if (room.status === 'ACTIVE' && !hasAnyConnectedParticipant(room)) {
      scheduleEmptyRoomClose(room);
    }
    return;
  }

  if (action === 'UNBAN_USER') {
    const targetAuthUserId = String(msg.authUserId ?? '').trim();
    if (!targetAuthUserId) return;
    const nextBanned = (room.policies.bannedUserIds ?? []).filter((id) => id !== targetAuthUserId);
    room.policies = { ...room.policies, bannedUserIds: nextBanned };
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { policies: room.policies })
      );
    }
    recordAudit(room, actor.name, 'REMOVED_USER_ALLOWED_BACK', targetAuthUserId, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'ADMIT_WAITING') {
    const waitId = String(msg.waitId ?? '');
    const waitUser = room.waitingRoom.get(waitId);
    if (!waitUser) return;
    const alreadyJoined = Array.from(room.participants.values()).some(
      (p) => p.authUserId === waitUser.authUserId
    );
    if (!alreadyJoined && room.participants.size >= MAX_ROOM_PARTICIPANTS) {
      sendJson(ws, {
        type: 'HOST_NOTICE',
        level: 'warning',
        message: `Meeting is full (maximum ${MAX_ROOM_PARTICIPANTS} participants).`,
      });
      return;
    }
    const role: Role = msg.role === 'VIEWER' ? 'VIEWER' : 'EDITOR';
    const isGuest = Boolean(waitUser.isGuest) || isGuestAuthId(waitUser.authUserId);
    room.waitingRoom.delete(waitId);
    const participant = await addParticipantToRoom(
      room,
      waitUser.authUserId,
      isGuest ? '' : waitUser.email,
      waitUser.name,
      role,
      sb ?? undefined,
      { isGuest }
    );
    const token = signSessionToken(
      {
        roomId: room.id,
        roomCode: room.code,
        userId: participant.id,
        authUserId: participant.authUserId,
        email: participant.email,
        name: participant.name,
        ...(isGuest ? { guest: true } : {}),
      },
      isGuest ? '12h' : '24h'
    );
    const waitConn = room.waitingSockets.get(waitId);
    if (waitConn) {
      sendJson(waitConn.ws, { type: 'ADMITTED', token, participantId: participant.id });
      waitConn.ws.close(1000, 'Admitted');
      room.waitingSockets.delete(waitId);
    }
    recordAudit(room, actor.name, 'ADMITTED', `${waitUser.name} (${role}${isGuest ? ', guest' : ''})`, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'ADMIT_ALL_WAITING') {
    const entries = Array.from(room.waitingRoom.values());
    let admittedCount = 0;
    for (const w of entries) {
      const alreadyJoined = Array.from(room.participants.values()).some(
        (p) => p.authUserId === w.authUserId
      );
      if (!alreadyJoined && room.participants.size >= MAX_ROOM_PARTICIPANTS) {
        sendJson(ws, {
          type: 'HOST_NOTICE',
          level: 'warning',
          message: `Meeting reached maximum capacity (${MAX_ROOM_PARTICIPANTS} participants).`,
        });
        break;
      }
      const isGuest = Boolean(w.isGuest) || isGuestAuthId(w.authUserId);
      room.waitingRoom.delete(w.id);
      const participant = await addParticipantToRoom(
        room,
        w.authUserId,
        isGuest ? '' : w.email,
        w.name,
        'EDITOR',
        sb ?? undefined,
        { isGuest }
      );
      admittedCount += 1;
      const token = signSessionToken(
        {
          roomId: room.id,
          roomCode: room.code,
          userId: participant.id,
          authUserId: participant.authUserId,
          email: participant.email,
          name: participant.name,
          ...(isGuest ? { guest: true } : {}),
        },
        isGuest ? '12h' : '24h'
      );
      const waitConn = room.waitingSockets.get(w.id);
      if (waitConn) {
        sendJson(waitConn.ws, { type: 'ADMITTED', token, participantId: participant.id });
        waitConn.ws.close(1000, 'Admitted');
        room.waitingSockets.delete(w.id);
      }
    }
    recordAudit(room, actor.name, 'ADMITTED_ALL', `${admittedCount} guests`, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'DENY_WAITING') {
    const waitId = String(msg.waitId ?? '');
    const waitUser = room.waitingRoom.get(waitId);
    if (!waitUser) return;
    room.waitingRoom.delete(waitId);
    const waitConn = room.waitingSockets.get(waitId);
    if (waitConn) {
      sendJson(waitConn.ws, {
        type: 'DENIED',
        reason: `Entry declined by ${actor.name}.`,
      });
      waitConn.ws.close(4003, 'Denied');
      room.waitingSockets.delete(waitId);
    }
    recordAudit(room, actor.name, 'DENIED_LOBBY', waitUser.name, actor.authUserId);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'FORCE_SYNC_ALL') {
    room.presenter.syncVersion += 1;
    if (sb) {
      void trackRoomWrite(
        room,
        updateRoomGovernance(sb, room.id, { presenter: room.presenter })
      );
    }
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, {
        type: 'FORCE_FOLLOW_SYNC',
        presenter: { ...room.presenter },
      });
    }
    recordAudit(room, actor.name, 'SYNCED_VIEWS', `${room.presenter.activeWorkspace} #${room.presenter.activeSlideIndex + 1}`, actor.authUserId, sb ?? undefined);
    broadcastRoomSnapshot(room);
    return;
  }

  if (action === 'END_MEETING') {
    if (actor.role !== 'HOST') return;
    await finalizeMeetingRoom(room, {
      actorName: actor.name,
      actorUserId: actor.authUserId,
      auditAction: 'MEETING_ENDED',
      auditDetails: 'Archived to Supabase',
      waitingReason: 'Meeting ended by host.',
      sbOverride: sb ?? undefined,
    });
  }
}

async function finalizeMeetingRoom(
  room: RoomRuntime,
  options: {
    actorName: string;
    actorUserId?: string | null;
    auditAction: string;
    auditDetails: string;
    waitingReason: string;
    sbOverride?: SbClient;
    evictFromMemory?: boolean;
  }
): Promise<void> {
  if (room.status === 'ENDED') return;

  const lockToken = await acquireDistributedLock(`finalize:${room.id}`, 15_000);
  if (!lockToken) return;

  try {
    // Re-check status because an interleaved caller may have ended the room while waiting for lock.
    if ((room.status as string) === 'ENDED') return;

    room.status = 'ENDED';
    room.endedAt = Date.now();
    clearEmptyRoomCloseTimer(room);
    clearDurationEndTimer(room);
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }

    for (const p of room.participants.values()) {
      p.online = false;
      p.isSpeaking = false;
      p.audioLevel = 0;
      p.isMuted = true;
    }

    const sb = options.sbOverride ?? getPersistenceClient(room);
    await flushRoomYDocs(room, sb ?? undefined);
    if (sb) {
      await updateRoomGovernance(sb, room.id, { status: 'ENDED', endedAt: room.endedAt });
      try {
        const [docxBuf, pptxBuf] = await Promise.all([
          exportDocxBuffer(room.title, room.docYdoc),
          exportPptxBuffer(room.title, room.slidesYdoc),
        ]);
        await Promise.all([
          uploadRoomExportToStorage(
            sb,
            room.id,
            'document.docx',
            'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            docxBuf
          ),
          uploadRoomExportToStorage(
            sb,
            room.id,
            'slides.pptx',
            'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            pptxBuf
          ),
        ]);
      } catch (err) {
        console.error('[Supabase Storage] Archive export error:', err);
      }
    }

    recordAudit(
      room,
      options.actorName,
      options.auditAction,
      options.auditDetails,
      options.actorUserId ?? null,
      sb ?? undefined
    );

    for (const waitConn of room.waitingSockets.values()) {
      sendJson(waitConn.ws, { type: 'DENIED', reason: options.waitingReason });
      waitConn.ws.close();
    }
    room.waitingSockets.clear();
    room.waitingRoom.clear();

    broadcastRoomSnapshot(room);
    for (const conn of room.connections.values()) {
      sendJson(conn.ws, { type: 'MEETING_ENDED', endedAt: room.endedAt });
    }
    void publishRoomEvent(room.id, {
      eventType: 'BROADCAST_JSON',
      payload: { type: 'MEETING_ENDED', endedAt: room.endedAt },
    });
    void cacheDelete(roomSnapshotCacheKey(room.id), roomCodeCacheKey(room.code));

    if (options.evictFromMemory && room.connections.size === 0) {
      activeRooms.delete(room.id);
      room.docAwareness.destroy();
      room.slidesAwareness.destroy();
      room.docYdoc.destroy();
      room.slidesYdoc.destroy();
    }
  } finally {
    await releaseDistributedLock(`finalize:${room.id}`, lockToken);
  }
}

export async function closeEmptyRoomIfIdle(room: RoomRuntime): Promise<boolean> {
  if (room.status === 'ENDED' || hasAnyConnectedParticipant(room)) {
    return false;
  }
  const minutes = Math.max(1, Math.round(EMPTY_ROOM_TIMEOUT_MS / 60000));
  await finalizeMeetingRoom(room, {
    actorName: 'System',
    actorUserId: room.hostAuthUserId,
    auditAction: 'SESSION_AUTO_CLOSED',
    auditDetails: `Auto-closed after ${minutes} minutes with no users present`,
    waitingReason: `Meeting session closed after ${minutes} minutes with no users present.`,
    evictFromMemory: true,
  });
  console.log(
    `[VoxBoard Room] Auto-closed empty room ${room.code} (${room.id}) after ${minutes}m with 0 users.`
  );
  return true;
}
