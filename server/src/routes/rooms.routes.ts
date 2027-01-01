import * as Y from 'yjs';
import { type Request, Router } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';
import { publishRoomEvent } from '../config/redis.js';
import { createUserSupabaseClient } from '../config/supabase.js';
import {
  type AuthenticatedRequest,
  requireAuth,
  verifySupabaseJwt,
} from '../middleware/auth.js';
import { createRateLimiter, extractClientIp } from '../middleware/rateLimit.js';
import {
  downloadRoomExportFromStorage,
  isUserMemberOfRoom,
  listRecentActiveRooms,
} from '../repositories/supabase.repository.js';
import {
  assertValidZipBuffer,
  exportDocxBuffer,
  exportPptxBuffer,
  importDocxToYDoc,
  importPptxToYDoc,
} from '../services/office.service.js';
import { mintWsTicket } from '../services/wsTicket.service.js';
import {
  broadcastRoomSnapshot,
  buildRoomSnapshot,
  createMeetingRoom,
  effectiveCanEditDoc,
  effectiveCanEditSlides,
  effectiveCanUseTools,
  flushRoomYDocs,
  getGuestRoomInfo,
  getOrLoadRoomByCode,
  isGuestAuthId,
  isHostOrCoHost,
  joinMeetingRoom,
  joinMeetingRoomAsGuest,
  recordAudit,
  registerImportedMeetingFile,
  syncRoomParticipantsFromDb,
  updatePreJoinDetails,
  verifySessionToken,
} from '../services/room.service.js';
import type { SessionTokenPayload } from '../types/index.js';

export const roomsRouter = Router();

function createDocumentUpload(expectedExt: '.docx' | '.pptx') {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: env.MAX_IMPORT_FILE_BYTES,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const lower = (file.originalname || '').toLowerCase();
      if (!lower.endsWith(expectedExt)) {
        cb(new Error(`Only ${expectedExt} files are accepted here.`));
        return;
      }
      cb(null, true);
    },
  });
}

const uploadDocx = createDocumentUpload('.docx');
const uploadPptx = createDocumentUpload('.pptx');

const roomWriteLimiter = createRateLimiter({
  name: 'room-write',
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_ROOM_JOIN_MAX,
});

const heavyFileLimiter = createRateLimiter({
  name: 'room-files',
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: env.RATE_LIMIT_HEAVY_MAX,
});

const guestInfoLimiter = createRateLimiter({
  name: 'guest-info',
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  max: 40,
});

function readGuestSessionPayload(req: Request): {
  roomToken: string;
  payload: SessionTokenPayload;
} | null {
  const roomToken = String(req.headers['x-room-token'] || req.body?.roomToken || '').trim();
  if (!roomToken) return null;
  const payload = verifySessionToken(roomToken);
  if (!payload || !payload.guest || !isGuestAuthId(payload.authUserId)) {
    return null;
  }
  return { roomToken, payload };
}

roomsRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rooms = await listRecentActiveRooms(req.supabase!, req.authUser!.userId, 20);
    res.json({ rooms });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load rooms' });
  }
});

// Minimal public metadata for unauthenticated visitors opening a meeting link.
roomsRouter.get('/:code/guest-info', guestInfoLimiter, async (req, res) => {
  try {
    const info = await getGuestRoomInfo(null, String(req.params.code));
    if (!info) {
      res.status(404).json({ error: 'Meeting room not found.' });
      return;
    }
    res.json(info);
  } catch {
    res.status(500).json({ error: 'Failed to load meeting info.' });
  }
});

// Join a meeting as an ephemeral guest without creating a Supabase account.
roomsRouter.post('/:code/guest-join', roomWriteLimiter, async (req, res) => {
  try {
    const code = String(req.params.code);
    const { displayName, passcode, requestedRole } = req.body ?? {};
    const cleanName = typeof displayName === 'string' ? displayName.trim() : '';
    if (!cleanName || cleanName.length > 60) {
      res.status(400).json({ error: 'Display name must be between 1 and 60 characters.' });
      return;
    }

    const result = await joinMeetingRoomAsGuest({
      code,
      displayName: cleanName,
      passcode: typeof passcode === 'string' ? passcode : undefined,
      requestedRole: requestedRole === 'VIEWER' ? 'VIEWER' : 'EDITOR',
      clientIp: extractClientIp(req),
    });

    if (result.status === 'ERROR') {
      res.status(result.code).json({ error: result.error });
      return;
    }

    if (result.status === 'WAITING') {
      res.status(202).json({
        status: 'WAITING',
        ticketToken: result.ticketToken,
        waitId: result.waitId,
        roomMeta: {
          code: result.room.code,
          title: result.room.title,
          agenda: result.room.agenda,
        },
      });
      return;
    }

    res.json({
      status: 'ACTIVE',
      token: result.token,
      participantId: result.participant.id,
      room: buildRoomSnapshot(result.room, result.participant),
    });
  } catch {
    res.status(500).json({ error: 'Failed to join meeting as guest.' });
  }
});

// Mints a short-lived (60s), single-use opaque ticket for WebSocket upgrade so JWTs never appear in WS URLs.
roomsRouter.post('/ws-ticket', roomWriteLimiter, async (req: AuthenticatedRequest, res, next) => {
  if (!req.headers.authorization) {
    const guest = readGuestSessionPayload(req);
    if (!guest) {
      res.status(401).json({ error: 'Authentication required via Authorization header.' });
      return;
    }
    try {
      const room = await getOrLoadRoomByCode(null, guest.payload.roomCode);
      if (!room || room.id !== guest.payload.roomId) {
        res.status(404).json({ error: 'Meeting room not found.' });
        return;
      }
      if (room.status === 'ENDED') {
        res.status(410).json({ error: 'Meeting has ended.' });
        return;
      }
      if (room.policies.bannedUserIds?.includes(guest.payload.authUserId)) {
        res.status(403).json({ error: 'You were removed from this meeting by the host.' });
        return;
      }
      if (!guest.payload.waiting && !room.participants.has(guest.payload.userId)) {
        res.status(403).json({ error: 'Guest session expired or revoked.' });
        return;
      }
      const minted = await mintWsTicket({
        roomToken: guest.roomToken,
        authToken: '',
        authUserId: guest.payload.authUserId,
      });
      res.json(minted);
    } catch {
      res.status(500).json({ error: 'Failed to issue WebSocket ticket.' });
    }
    return;
  }
  next();
}, requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const roomToken = String(req.headers['x-room-token'] || req.body?.roomToken || '').trim();
    const payload = verifySessionToken(roomToken);
    if (!payload || payload.guest || payload.authUserId !== req.authUser!.userId) {
      res.status(401).json({ error: 'Invalid room session token.' });
      return;
    }

    const minted = await mintWsTicket({
      roomToken,
      authToken: req.supabaseAccessToken!,
      authUserId: req.authUser!.userId,
    });
    res.json(minted);
  } catch {
    res.status(500).json({ error: 'Failed to issue WebSocket ticket.' });
  }
});

roomsRouter.post('/', roomWriteLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const {
      title,
      agenda,
      passcode,
      waitingRoomEnabled,
      allowSelfUnmute,
      initialWorkspace,
      policies,
    } = req.body ?? {};
    if (!title || typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Meeting title is required.' });
      return;
    }

    const created = await createMeetingRoom({
      sb: req.supabase!,
      memberToken: req.supabaseAccessToken!,
      authUser: req.authUser!,
      title,
      agenda,
      passcode,
      waitingRoomEnabled: Boolean(waitingRoomEnabled),
      allowSelfUnmute: allowSelfUnmute !== undefined ? Boolean(allowSelfUnmute) : true,
      initialWorkspace: initialWorkspace === 'doc' ? 'doc' : 'slides',
      policies,
    });

    res.status(201).json({
      token: created.token,
      participantId: created.host.id,
      room: buildRoomSnapshot(created.room, created.host),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create room' });
  }
});

roomsRouter.post('/:code/join', roomWriteLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const code = String(req.params.code);
    const { passcode, requestedRole } = req.body ?? {};

    const result = await joinMeetingRoom({
      sb: req.supabase!,
      memberToken: req.supabaseAccessToken!,
      authUser: req.authUser!,
      code,
      passcode,
      requestedRole,
    });

    if (result.status === 'ERROR') {
      res.status(result.code).json({ error: result.error });
      return;
    }

    if (result.status === 'WAITING') {
      res.status(202).json({
        status: 'WAITING',
        ticketToken: result.ticketToken,
        waitId: result.waitId,
        roomMeta: {
          code: result.room.code,
          title: result.room.title,
          agenda: result.room.agenda,
        },
      });
      return;
    }

    res.json({
      status: 'ACTIVE',
      token: result.token,
      participantId: result.participant.id,
      room: buildRoomSnapshot(result.room, result.participant),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to join room' });
  }
});

roomsRouter.get('/:code/session', async (req: AuthenticatedRequest, res, next) => {
  if (!req.headers.authorization) {
    const guest = readGuestSessionPayload(req);
    if (!guest || guest.payload.waiting) {
      res.status(401).json({ error: 'Invalid room session.' });
      return;
    }
    try {
      const room = await getOrLoadRoomByCode(null, String(req.params.code));
      if (!room || room.id !== guest.payload.roomId) {
        res.status(404).json({ error: 'Meeting room not found.' });
        return;
      }
      if (room.status === 'ENDED') {
        res.status(410).json({ error: 'Meeting has ended.' });
        return;
      }
      if (room.policies.bannedUserIds?.includes(guest.payload.authUserId)) {
        res.status(403).json({ error: 'You were removed from this meeting by the host.' });
        return;
      }
      const participant = room.participants.get(guest.payload.userId);
      if (!participant) {
        res.status(403).json({ error: 'Participant no longer in room.' });
        return;
      }
      res.json({
        participantId: participant.id,
        room: buildRoomSnapshot(room, participant),
      });
    } catch {
      res.status(500).json({ error: 'Failed to validate session' });
    }
    return;
  }
  next();
}, requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const roomToken = String(req.headers['x-room-token'] || '');
    const payload = verifySessionToken(roomToken);
    if (!payload || payload.waiting || payload.guest || payload.authUserId !== req.authUser!.userId) {
      res.status(401).json({ error: 'Invalid room session.' });
      return;
    }
    const room = await getOrLoadRoomByCode(
      req.supabase!,
      String(req.params.code),
      req.supabaseAccessToken!
    );
    if (!room || room.id !== payload.roomId) {
      res.status(404).json({ error: 'Meeting room not found.' });
      return;
    }
    if (room.status === 'ENDED') {
      res.status(410).json({ error: 'Meeting has ended.' });
      return;
    }
    let participant = room.participants.get(payload.userId);
    if (!participant) {
      await syncRoomParticipantsFromDb(room, req.supabase!, { force: true });
      participant = room.participants.get(payload.userId);
    }
    if (!participant) {
      res.status(403).json({ error: 'Participant no longer in room.' });
      return;
    }
    res.json({
      participantId: participant.id,
      room: buildRoomSnapshot(room, participant),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to validate session' });
  }
});

roomsRouter.patch('/:code/prejoin', roomWriteLimiter, async (req: AuthenticatedRequest, res, next) => {
  if (!req.headers.authorization) {
    const guest = readGuestSessionPayload(req);
    if (!guest || guest.payload.waiting) {
      res.status(401).json({ error: 'Invalid room session.' });
      return;
    }
    try {
      const { displayName, title } = (req.body ?? {}) as {
        displayName?: unknown;
        title?: unknown;
      };
      const result = await updatePreJoinDetails({
        sb: null,
        memberToken: '',
        authUserId: guest.payload.authUserId,
        code: String(req.params.code),
        roomToken: guest.roomToken,
        displayName: typeof displayName === 'string' ? displayName : undefined,
        title: typeof title === 'string' ? title : undefined,
      });
      if (result.status === 'ERROR') {
        res.status(result.code).json({ error: result.error });
        return;
      }
      res.json({
        participantId: result.participant.id,
        room: buildRoomSnapshot(result.room, result.participant),
      });
    } catch {
      res.status(500).json({ error: 'Failed to update meeting setup' });
    }
    return;
  }
  next();
}, requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const roomToken = String(req.headers['x-room-token'] || '');
    const { displayName, title } = (req.body ?? {}) as {
      displayName?: unknown;
      title?: unknown;
    };

    const result = await updatePreJoinDetails({
      sb: req.supabase!,
      memberToken: req.supabaseAccessToken!,
      authUserId: req.authUser!.userId,
      code: String(req.params.code),
      roomToken,
      displayName: typeof displayName === 'string' ? displayName : undefined,
      title: typeof title === 'string' ? title : undefined,
    });

    if (result.status === 'ERROR') {
      res.status(result.code).json({ error: result.error });
      return;
    }

    res.json({
      participantId: result.participant.id,
      room: buildRoomSnapshot(result.room, result.participant),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update meeting setup' });
  }
});

roomsRouter.post('/:code/import/docx', heavyFileLimiter, uploadDocx.single('file'), async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const payload = verifySessionToken(authHeader.replace(/^Bearer\s+/i, '').trim());
    if (!payload || payload.waiting) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (payload.guest || isGuestAuthId(payload.authUserId)) {
      res.status(403).json({ error: 'Sign in to import files into this meeting.' });
      return;
    }
    const sbHeader = String(req.headers['x-supabase-token'] || '').trim();
    if (sbHeader) {
      const sbUser = await verifySupabaseJwt(sbHeader);
      if (!sbUser || sbUser.userId !== payload.authUserId) {
        res.status(401).json({ error: 'Session identity mismatch.' });
        return;
      }
    }
    const sb = sbHeader ? createUserSupabaseClient(sbHeader) : null;
    const room = await getOrLoadRoomByCode(sb, String(req.params.code), sbHeader);
    if (!room || room.id !== payload.roomId) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    let actor = room.participants.get(payload.userId);
    if (!actor && sb) {
      await syncRoomParticipantsFromDb(room, sb, { force: true });
      actor = room.participants.get(payload.userId);
    }
    if (
      !actor ||
      room.status === 'ENDED' ||
      !effectiveCanUseTools(room, actor) ||
      (room.policies.docLocked && !isHostOrCoHost(actor.role))
    ) {
      res.status(403).json({ error: 'Word editing is locked or restricted.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No .docx file uploaded.' });
      return;
    }
    assertValidZipBuffer(req.file.buffer);
    const prevStateBytes = Y.encodeStateAsUpdate(room.docYdoc);
    const result = await importDocxToYDoc(req.file.buffer, room.docYdoc);
    const docUpdateBase64 = Buffer.from(result.updateBytes).toString('base64');
    const savedFile = await registerImportedMeetingFile({
      room,
      workspace: 'doc',
      actor,
      fileName: req.file.originalname,
      prevStateBytes,
      newStateBytes: result.updateBytes,
      sb: sb ?? undefined,
    });
    await flushRoomYDocs(room, sb ?? undefined);
    void publishRoomEvent(room.id, {
      eventType: 'DOC_YJS_UPDATE',
      updateBase64: docUpdateBase64,
    });
    recordAudit(
      room,
      actor.name,
      'IMPORTED_DOCX',
      `${req.file.originalname} (${result.blocksCount} blocks)`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    res.json({
      ok: true,
      blocksCount: result.blocksCount,
      docUpdateBase64,
      fileId: savedFile.id,
      fileTitle: savedFile.title,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed' });
  }
});

roomsRouter.post('/:code/import/pptx', heavyFileLimiter, uploadPptx.single('file'), async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const payload = verifySessionToken(authHeader.replace(/^Bearer\s+/i, '').trim());
    if (!payload || payload.waiting) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    if (payload.guest || isGuestAuthId(payload.authUserId)) {
      res.status(403).json({ error: 'Sign in to import files into this meeting.' });
      return;
    }
    const sbHeader = String(req.headers['x-supabase-token'] || '').trim();
    if (sbHeader) {
      const sbUser = await verifySupabaseJwt(sbHeader);
      if (!sbUser || sbUser.userId !== payload.authUserId) {
        res.status(401).json({ error: 'Session identity mismatch.' });
        return;
      }
    }
    const sb = sbHeader ? createUserSupabaseClient(sbHeader) : null;
    const room = await getOrLoadRoomByCode(sb, String(req.params.code), sbHeader);
    if (!room || room.id !== payload.roomId) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    let actor = room.participants.get(payload.userId);
    if (!actor && sb) {
      await syncRoomParticipantsFromDb(room, sb, { force: true });
      actor = room.participants.get(payload.userId);
    }
    if (
      !actor ||
      room.status === 'ENDED' ||
      !effectiveCanUseTools(room, actor) ||
      (room.policies.slidesLocked && !isHostOrCoHost(actor.role))
    ) {
      res.status(403).json({ error: 'Slide editing is locked or restricted.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No .pptx file uploaded.' });
      return;
    }
    assertValidZipBuffer(req.file.buffer);
    const prevStateBytes = Y.encodeStateAsUpdate(room.slidesYdoc);
    const result = await importPptxToYDoc(req.file.buffer, room.slidesYdoc);
    const slidesUpdateBase64 = Buffer.from(result.updateBytes).toString('base64');
    const savedFile = await registerImportedMeetingFile({
      room,
      workspace: 'slides',
      actor,
      fileName: req.file.originalname,
      prevStateBytes,
      newStateBytes: result.updateBytes,
      sb: sb ?? undefined,
    });
    await flushRoomYDocs(room, sb ?? undefined);
    void publishRoomEvent(room.id, {
      eventType: 'SLIDES_YJS_UPDATE',
      updateBase64: slidesUpdateBase64,
    });
    recordAudit(
      room,
      actor.name,
      'IMPORTED_PPTX',
      `${req.file.originalname} (${result.slidesCount} slides)`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    res.json({
      ok: true,
      slidesCount: result.slidesCount,
      slidesUpdateBase64,
      fileId: savedFile.id,
      fileTitle: savedFile.title,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Import failed' });
  }
});

async function authorizeRoomExport(req: Request, roomCode: string) {
  // Strictly header-based auth (never accept tokens in URL query strings)
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() || '';
  const roomToken = String(req.headers['x-room-token'] || '').trim();
  const authToken = String(req.headers['x-supabase-token'] || bearer || '').trim();

  if (authToken) {
    const authUser = await verifySupabaseJwt(authToken);
    if (!authUser) {
      return { error: 401 as const, room: null, sb: null };
    }
    const sb = createUserSupabaseClient(authToken);

    if (roomToken) {
      const payload = verifySessionToken(roomToken);
      if (payload && !payload.waiting && payload.authUserId === authUser.userId) {
        const room = await getOrLoadRoomByCode(sb, roomCode, authToken);
        if (room && room.id === payload.roomId) {
          return { error: null, room, sb };
        }
      }
    }

    const room = await getOrLoadRoomByCode(sb, roomCode, authToken);
    if (!room) return { error: 404 as const, room: null, sb: null };
    if (await isUserMemberOfRoom(sb, room.id, authUser.userId)) {
      return { error: null, room, sb };
    }
    return { error: 403 as const, room: null, sb: null };
  }

  // Allow active ephemeral guests to export the current room document/deck
  if (roomToken) {
    const payload = verifySessionToken(roomToken);
    if (payload && !payload.waiting && payload.guest && isGuestAuthId(payload.authUserId)) {
      const room = await getOrLoadRoomByCode(null, roomCode);
      if (!room || room.id !== payload.roomId) {
        return { error: 404 as const, room: null, sb: null };
      }
      if (room.policies.bannedUserIds?.includes(payload.authUserId)) {
        return { error: 403 as const, room: null, sb: null };
      }
      if (!room.participants.has(payload.userId)) {
        return { error: 403 as const, room: null, sb: null };
      }
      return { error: null, room, sb: null };
    }
  }

  return { error: 401 as const, room: null, sb: null };
}

roomsRouter.get('/:code/export/docx', heavyFileLimiter, async (req, res) => {
  try {
    const check = await authorizeRoomExport(req, String(req.params.code));
    if (check.error || !check.room) {
      res.status(check.error || 401).json({
        error: check.error === 404 ? 'Room not found' : 'Unauthorized',
      });
      return;
    }
    const { room, sb } = check;
    let buffer: Buffer | null = null;
    if (room.status === 'ENDED' && sb) {
      buffer = await downloadRoomExportFromStorage(sb, room.id, 'document.docx');
    }
    if (!buffer) {
      buffer = await exportDocxBuffer(room.title, room.docYdoc);
    }
    const safeName =
      room.title.replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '_') || room.code;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.docx"`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Export failed' });
  }
});

roomsRouter.get('/:code/export/pptx', heavyFileLimiter, async (req, res) => {
  try {
    const check = await authorizeRoomExport(req, String(req.params.code));
    if (check.error || !check.room) {
      res.status(check.error || 401).json({
        error: check.error === 404 ? 'Room not found' : 'Unauthorized',
      });
      return;
    }
    const { room, sb } = check;
    let buffer: Buffer | null = null;
    if (room.status === 'ENDED' && sb) {
      buffer = await downloadRoomExportFromStorage(sb, room.id, 'slides.pptx');
    }
    if (!buffer) {
      buffer = await exportPptxBuffer(room.title, room.slidesYdoc);
    }
    const safeName =
      room.title.replace(/[^a-z0-9-_ ]/gi, '').trim().replace(/\s+/g, '_') || room.code;
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.pptx"`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Export failed' });
  }
});
