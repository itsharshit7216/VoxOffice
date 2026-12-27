import { type Request, Router } from 'express';
import multer from 'multer';
import { env } from '../config/env.js';
import { createUserSupabaseClient, supabaseAdmin } from '../config/supabase.js';
import {
  type AuthenticatedRequest,
  requireAuth,
  verifySupabaseJwt,
} from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';
import {
  downloadRoomExportFromStorage,
  isUserMemberOfRoom,
  listRecentActiveRooms,
  type SbClient,
} from '../repositories/supabase.repository.js';
import {
  exportDocxBuffer,
  exportPptxBuffer,
  importDocxToYDoc,
  importPptxToYDoc,
} from '../services/office.service.js';
import {
  broadcastRoomSnapshot,
  buildRoomSnapshot,
  createMeetingRoom,
  effectiveCanEditDoc,
  effectiveCanEditSlides,
  flushRoomYDocs,
  getOrLoadRoomByCode,
  joinMeetingRoom,
  recordAudit,
  updatePreJoinDetails,
  verifySessionToken,
} from '../services/room.service.js';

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

roomsRouter.get('/', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const rooms = await listRecentActiveRooms(req.supabase!, 20);
    res.json({ rooms });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load rooms' });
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
      room: buildRoomSnapshot(created.room),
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
      room: buildRoomSnapshot(result.room),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to join room' });
  }
});

roomsRouter.get('/:code/session', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const roomToken = String(req.headers['x-room-token'] || '');
    const payload = verifySessionToken(roomToken);
    if (!payload || payload.waiting || payload.authUserId !== req.authUser!.userId) {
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
    const participant = room.participants.get(payload.userId);
    if (!participant) {
      res.status(403).json({ error: 'Participant no longer in room.' });
      return;
    }
    res.json({
      participantId: participant.id,
      room: buildRoomSnapshot(room),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to validate session' });
  }
});

roomsRouter.patch('/:code/prejoin', roomWriteLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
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
      room: buildRoomSnapshot(result.room),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update meeting setup' });
  }
});

roomsRouter.post('/:code/import/docx', heavyFileLimiter, uploadDocx.single('file'), async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const payload = verifySessionToken(authHeader.replace(/^Bearer\s+/i, ''));
    if (!payload || payload.waiting) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const sbHeader = String(req.headers['x-supabase-token'] || '');
    const sb = sbHeader ? createUserSupabaseClient(sbHeader) : null;
    const room = await getOrLoadRoomByCode(sb, String(req.params.code), sbHeader);
    if (!room || room.id !== payload.roomId) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const actor = room.participants.get(payload.userId);
    if (!actor || !effectiveCanEditDoc(room, actor)) {
      res.status(403).json({ error: 'Word editing is locked or restricted.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No .docx file uploaded.' });
      return;
    }
    const result = await importDocxToYDoc(req.file.buffer, room.docYdoc);
    await flushRoomYDocs(room, sb ?? undefined);
    recordAudit(
      room,
      actor.name,
      'IMPORTED_DOCX',
      `${req.file.originalname} (${result.blocksCount} blocks)`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Import failed' });
  }
});

roomsRouter.post('/:code/import/pptx', heavyFileLimiter, uploadPptx.single('file'), async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const payload = verifySessionToken(authHeader.replace(/^Bearer\s+/i, ''));
    if (!payload || payload.waiting) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const sbHeader = String(req.headers['x-supabase-token'] || '');
    const sb = sbHeader ? createUserSupabaseClient(sbHeader) : null;
    const room = await getOrLoadRoomByCode(sb, String(req.params.code), sbHeader);
    if (!room || room.id !== payload.roomId) {
      res.status(404).json({ error: 'Room not found' });
      return;
    }
    const actor = room.participants.get(payload.userId);
    if (!actor || !effectiveCanEditSlides(room, actor)) {
      res.status(403).json({ error: 'Slide editing is locked or restricted.' });
      return;
    }
    if (!req.file) {
      res.status(400).json({ error: 'No .pptx file uploaded.' });
      return;
    }
    const result = await importPptxToYDoc(req.file.buffer, room.slidesYdoc);
    await flushRoomYDocs(room, sb ?? undefined);
    recordAudit(
      room,
      actor.name,
      'IMPORTED_PPTX',
      `${req.file.originalname} (${result.slidesCount} slides)`,
      actor.authUserId,
      sb ?? undefined
    );
    broadcastRoomSnapshot(room);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Import failed' });
  }
});

async function authorizeRoomExport(req: Request, roomCode: string) {
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, '').trim() || '';
  const roomToken = String(req.query.token || bearer || '');
  const authToken = String(req.query.authToken || req.headers['x-supabase-token'] || '');

  let sb: SbClient | null = authToken ? createUserSupabaseClient(authToken) : supabaseAdmin;

  if (roomToken) {
    const payload = verifySessionToken(roomToken);
    if (payload && !payload.waiting) {
      const room = await getOrLoadRoomByCode(sb, roomCode, authToken);
      if (room && room.id === payload.roomId) {
        return { error: null, room, sb };
      }
    }
  }

  const candidateSbToken = authToken || bearer;
  if (candidateSbToken) {
    const authUser = await verifySupabaseJwt(candidateSbToken);
    if (authUser) {
      sb = createUserSupabaseClient(candidateSbToken);
      const room = await getOrLoadRoomByCode(sb, roomCode, candidateSbToken);
      if (!room) return { error: 404 as const, room: null, sb: null };
      if (await isUserMemberOfRoom(sb, room.id, authUser.userId)) {
        return { error: null, room, sb };
      }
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
