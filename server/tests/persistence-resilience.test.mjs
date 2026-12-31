import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { WebSocket, WebSocketServer } from 'ws';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import {
  CH_DOC_SYNC,
  CH_SLIDES_SYNC,
  flushAllRoomsOnShutdown,
  flushRoomYDocs,
  getOrLoadRoomById,
  handleActiveSocketConnection,
  resolveInitialRoomYDocs,
  trackRoomWrite,
} from '../dist/services/room.service.js';

function createFakeSupabase({
  roomRow,
  snapshot = null,
  participants = [],
  files = [],
  chat = [],
  auditLogs = [],
  onRoomDocsUpsert,
  onMeetingFileUpsert,
  onRoomsUpdate,
  onParticipantsSelect,
} = {}) {
  const store = {
    roomRow: roomRow ? { ...roomRow } : null,
    snapshot: snapshot ? { ...snapshot } : null,
    participants: participants.map((p) => ({ ...p })),
    files: new Map(files.map((f) => [f.id, { ...f }])),
    chat: [...chat],
    auditLogs: [...auditLogs],
  };

  const makeResult = (data, error = null) => ({ data, error });

  return {
    store,
    from(table) {
      const filters = [];
      let isMaybeSingle = false;
      const chain = {
        select() {
          return chain;
        },
        eq(col, val) {
          filters.push([col, val]);
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        maybeSingle() {
          isMaybeSingle = true;
          return chain;
        },
        async upsert(row) {
          if (table === 'room_documents') {
            if (onRoomDocsUpsert) {
              const res = await onRoomDocsUpsert(row, store);
              if (res?.error) return res;
            }
            store.snapshot = { ...row };
            return makeResult(row, null);
          }
          if (table === 'meeting_files') {
            if (onMeetingFileUpsert) {
              const res = await onMeetingFileUpsert(row, store);
              if (res?.error) return res;
            }
            store.files.set(row.id, { ...row });
            return makeResult(row, null);
          }
          return makeResult(row, null);
        },
        async insert(row) {
          if (table === 'chat_messages') store.chat.push({ ...row });
          if (table === 'audit_logs') store.auditLogs.push({ ...row });
          return makeResult(row, null);
        },
        update(patch) {
          return {
            async eq() {
              if (table === 'rooms' && store.roomRow) {
                if (onRoomsUpdate) {
                  const res = await onRoomsUpdate(patch, store);
                  if (res?.error) return res;
                }
                store.roomRow = { ...store.roomRow, ...patch };
              }
              return makeResult(null, null);
            },
          };
        },
        then(resolve, reject) {
          (async () => {
            if (table === 'rooms') {
              return makeResult(isMaybeSingle ? store.roomRow : store.roomRow ? [store.roomRow] : [], null);
            }
            if (table === 'room_documents') {
              return makeResult(store.snapshot, null);
            }
            if (table === 'participants') {
              if (onParticipantsSelect) await onParticipantsSelect();
              return makeResult(store.participants, null);
            }
            if (table === 'chat_messages') return makeResult(store.chat, null);
            if (table === 'audit_logs') return makeResult(store.auditLogs, null);
            if (table === 'meeting_files') return makeResult(Array.from(store.files.values()), null);
            return makeResult([], null);
          })().then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

function makeRoomRow(id) {
  return {
    id,
    code: 'TEST-9901',
    title: 'Resilience Test',
    agenda: '',
    has_passcode: false,
    host_user_id: 'auth-host',
    host_participant_id: 'usr-host',
    status: 'ACTIVE',
    created_at: new Date(1000).toISOString(),
    ended_at: null,
    policies_json: {
      waitingRoomEnabled: false,
      isLocked: false,
      allowSelfUnmute: true,
      docLocked: false,
      slidesLocked: false,
      lockFreeRoam: false,
      priorityAudioDucking: true,
      allowParticipantTools: true,
      toolsPermissionOverrides: {},
    },
    presenter_json: {
      presenterId: 'usr-host',
      activeWorkspace: 'doc',
      activeSlideIndex: 0,
      syncVersion: 1,
      activeDocFileId: 'file-doc-1',
      activeSlidesFileId: 'file-slides-1',
    },
  };
}

function makeDocWithText(text) {
  const doc = new Y.Doc();
  doc.getText('content').insert(0, text);
  return doc;
}

describe('Server restart & persistence resilience', () => {
  it('serializes overlapping flushRoomYDocs calls so a stale write never overwrites newer edits', async () => {
    const doc = makeDocWithText('v1');
    const slides = makeDocWithText('s1');
    let callCount = 0;
    let releaseFirst;
    const firstEntered = new Promise((r) => {
      // resolved inside upsert
      globalThis.__firstEnteredResolve = r;
    });

    const fakeSb = createFakeSupabase({
      onRoomDocsUpsert: async () => {
        callCount += 1;
        if (callCount === 1) {
          globalThis.__firstEnteredResolve?.();
          await new Promise((r) => {
            releaseFirst = r;
          });
        }
        return { data: null, error: null };
      },
    });

    const room = {
      id: 'rm-serial',
      title: 'Serial',
      presenter: {
        presenterId: 'usr-host',
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 1,
        activeDocFileId: 'f-doc',
      },
      docYdoc: doc,
      slidesYdoc: slides,
      files: new Map(),
      saveTimer: null,
      saveInFlight: null,
      saveDirty: false,
      saveRetryCount: 0,
      dirtyFileIds: new Set(),
      pendingWrites: new Set(),
      lastMemberToken: '',
      memberTokens: new Map(),
    };

    const p1 = flushRoomYDocs(room, fakeSb);
    await firstEntered;

    // Make a newer edit while the first snapshot write is still in flight
    doc.getText('content').insert(2, '-v2-final');
    const p2 = flushRoomYDocs(room, fakeSb);

    // Release the first write and wait for both flushes
    releaseFirst();
    await Promise.all([p1, p2]);

    const recovered = new Y.Doc();
    Y.applyUpdate(recovered, Buffer.from(fakeSb.store.snapshot.doc_state_b64, 'base64'));
    assert.equal(recovered.getText('content').toString(), 'v1-v2-final');
    assert.equal(callCount, 2);
    doc.destroy();
    slides.destroy();
    recovered.destroy();
  });

  it('retains saveDirty and schedules retry when a Supabase snapshot write fails', async () => {
    const doc = makeDocWithText('important-draft');
    const slides = makeDocWithText('slide-1');
    let attempts = 0;

    const fakeSb = createFakeSupabase({
      onRoomDocsUpsert: async () => {
        attempts += 1;
        if (attempts === 1) {
          return { data: null, error: { message: 'transient DB timeout' } };
        }
        return { data: null, error: null };
      },
    });

    const room = {
      id: 'rm-retry',
      title: 'Retry',
      presenter: {
        presenterId: 'usr-host',
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 1,
      },
      docYdoc: doc,
      slidesYdoc: slides,
      files: new Map(),
      saveTimer: null,
      saveInFlight: null,
      saveDirty: false,
      saveRetryCount: 0,
      dirtyFileIds: new Set(),
      pendingWrites: new Set(),
      lastMemberToken: '',
      memberTokens: new Map(),
    };

    await flushRoomYDocs(room, fakeSb);
    assert.equal(room.saveDirty, true);
    assert.ok(room.saveTimer, 'Retry timer must be scheduled after failed write');
    assert.equal(fakeSb.store.snapshot, null);

    // Trigger next flush (simulating retry firing once DB recovers)
    await flushRoomYDocs(room, fakeSb);
    assert.equal(room.saveDirty, false);
    assert.equal(room.saveRetryCount, 0);
    assert.equal(room.saveTimer, null);

    const recovered = new Y.Doc();
    Y.applyUpdate(recovered, Buffer.from(fakeSb.store.snapshot.doc_state_b64, 'base64'));
    assert.equal(recovered.getText('content').toString(), 'important-draft');

    doc.destroy();
    slides.destroy();
    recovered.destroy();
  });

  it('recovers Word and Slides from meeting_files when room_documents is empty or missing', () => {
    const savedDoc = makeDocWithText('Recovered Word Content');
    const savedSlides = makeDocWithText('Recovered Slide Deck');
    const targetDoc = new Y.Doc();
    const targetSlides = new Y.Doc();

    const dbFiles = [
      {
        id: 'file-doc-1',
        roomId: 'rm-recover',
        workspace: 'doc',
        title: 'Main Doc',
        ownerId: 'u1',
        ownerAuthUserId: 'a1',
        ownerName: 'Host',
        controllerId: 'u1',
        controllerAuthUserId: 'a1',
        controllerName: 'Host',
        shareSettings: { editMode: 'all', allowedEditorIds: [], requireApproval: true },
        stateBytes: Y.encodeStateAsUpdate(savedDoc),
        createdAt: 1000,
        updatedAt: 2000,
      },
      {
        id: 'file-slides-1',
        roomId: 'rm-recover',
        workspace: 'slides',
        title: 'Main Deck',
        ownerId: 'u1',
        ownerAuthUserId: 'a1',
        ownerName: 'Host',
        controllerId: 'u1',
        controllerAuthUserId: 'a1',
        controllerName: 'Host',
        shareSettings: { editMode: 'all', allowedEditorIds: [], requireApproval: true },
        stateBytes: Y.encodeStateAsUpdate(savedSlides),
        createdAt: 1000,
        updatedAt: 2000,
      },
    ];

    const result = resolveInitialRoomYDocs(
      null,
      dbFiles,
      {
        presenterId: 'u1',
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 1,
        activeDocFileId: 'file-doc-1',
        activeSlidesFileId: 'file-slides-1',
      },
      'Recovery Room',
      targetDoc,
      targetSlides
    );

    assert.equal(result.seededDoc, false);
    assert.equal(result.seededSlides, false);
    assert.equal(targetDoc.getText('content').toString(), 'Recovered Word Content');
    assert.equal(targetSlides.getText('content').toString(), 'Recovered Slide Deck');

    savedDoc.destroy();
    savedSlides.destroy();
    targetDoc.destroy();
    targetSlides.destroy();
  });

  it('buffers early WebSocket frames during reconnect and flushes pending writes on shutdown', { timeout: 10_000 }, async () => {
    const baseDoc = makeDocWithText('BeforeRestart');
    const baseSlides = makeDocWithText('SlidesBeforeRestart');
    const roomId = `rm-ws-${Date.now()}`;
    const fakeSb = createFakeSupabase({
      roomRow: makeRoomRow(roomId),
      snapshot: {
        room_id: roomId,
        doc_state_b64: Buffer.from(Y.encodeStateAsUpdate(baseDoc)).toString('base64'),
        slides_state_b64: Buffer.from(Y.encodeStateAsUpdate(baseSlides)).toString('base64'),
      },
      participants: [
        {
          id: 'usr-host',
          room_id: roomId,
          user_id: 'auth-host',
          email: 'host@example.com',
          name: 'Host',
          color: '#2563eb',
          role: 'HOST',
          can_speak: true,
          force_muted: false,
          can_edit_doc: true,
          can_edit_slide: true,
          joined_at: new Date(1000).toISOString(),
        },
      ],
    });

    const room = await getOrLoadRoomById(fakeSb, roomId, '');
    assert.ok(room);

    // Track an in-flight write and verify flushAllRoomsOnShutdown awaits it
    let trackedDone = false;
    void trackRoomWrite(
      room,
      new Promise((resolve) =>
        setTimeout(() => {
          trackedDone = true;
          resolve(true);
        }, 40)
      )
    );
    await flushAllRoomsOnShutdown();
    assert.equal(trackedDone, true);

    // Start a real ephemeral WebSocket server testing early frame buffering while async setup is in flight
    const server = http.createServer();
    const wss = new WebSocketServer({ server });
    let releaseSetup;
    wss.on('connection', (ws) => {
      void handleActiveSocketConnection(
        ws,
        {
          userId: 'usr-host',
          authUserId: 'auth-host',
          roomId,
          email: 'host@example.com',
          name: 'Host',
          role: 'HOST',
          waiting: false,
        },
        // Non-empty malformed JWT forces handleActiveSocketConnection through async verifySupabaseJwt
        // before attaching the real ws.on('message') handler, exposing the early-frame race if unbuffered.
        'header.payload.signature'
      );
      releaseSetup?.();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    // Client already holds offline edits made while the server was restarting
    const clientDoc = new Y.Doc();
    Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(baseDoc));
    clientDoc.getText('content').insert(13, '+OfflineEdit');

    const clientSlides = new Y.Doc();
    Y.applyUpdate(clientSlides, Y.encodeStateAsUpdate(baseSlides));
    clientSlides.getText('content').insert(19, '+OfflineSlide');

    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.binaryType = 'arraybuffer';

    const receivedChat = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for buffered chat')), 4000);
      ws.on('message', (data, isBinary) => {
        if (isBinary) {
          const buf = new Uint8Array(data);
          const ch = buf[0];
          const dec = decoding.createDecoder(buf.subarray(1));
          const enc = encoding.createEncoder();
          encoding.writeUint8(enc, ch);
          const target = ch === CH_DOC_SYNC ? clientDoc : ch === CH_SLIDES_SYNC ? clientSlides : null;
          if (target) {
            syncProtocol.readSyncMessage(dec, enc, target, 'remote');
            if (encoding.length(enc) > 1) {
              ws.send(encoding.toUint8Array(enc));
            }
          }
          return;
        }
        const parsed = JSON.parse(data.toString());
        if (parsed.type === 'CHAT_MESSAGE' && parsed.message?.content === 'sent-during-handshake') {
          clearTimeout(timeout);
          resolve(parsed.message);
        }
      });
    });

    await new Promise((resolve) => ws.on('open', resolve));

    // Send SyncStep1 + chat IMMEDIATELY on open — while server is still inside async verifySupabaseJwt!
    const docStep1 = encoding.createEncoder();
    encoding.writeUint8(docStep1, CH_DOC_SYNC);
    syncProtocol.writeSyncStep1(docStep1, clientDoc);
    ws.send(encoding.toUint8Array(docStep1));

    const slidesStep1 = encoding.createEncoder();
    encoding.writeUint8(slidesStep1, CH_SLIDES_SYNC);
    syncProtocol.writeSyncStep1(slidesStep1, clientSlides);
    ws.send(encoding.toUint8Array(slidesStep1));

    ws.send(JSON.stringify({ type: 'CHAT_SEND', content: 'sent-during-handshake' }));

    const chatMsg = await receivedChat;
    assert.equal(chatMsg.content, 'sent-during-handshake');

    // Give SyncStep2 a moment to apply and verify zero lost offline edits on server
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(room.docYdoc.getText('content').toString(), 'BeforeRestart+OfflineEdit');
    assert.equal(room.slidesYdoc.getText('content').toString(), 'SlidesBeforeRestart+OfflineSlide');

    // Persist and verify fresh restart recovery
    await flushRoomYDocs(room, fakeSb);
    const restartedDoc = new Y.Doc();
    Y.applyUpdate(restartedDoc, Buffer.from(fakeSb.store.snapshot.doc_state_b64, 'base64'));
    assert.equal(restartedDoc.getText('content').toString(), 'BeforeRestart+OfflineEdit');

    ws.close();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    if (room.saveTimer) {
      clearTimeout(room.saveTimer);
      room.saveTimer = null;
    }
    if (room.emptyCloseTimer) {
      clearTimeout(room.emptyCloseTimer);
      room.emptyCloseTimer = null;
    }
    if (room.durationCloseTimer) {
      clearTimeout(room.durationCloseTimer);
      room.durationCloseTimer = null;
    }
    room.docAwareness.destroy();
    room.slidesAwareness.destroy();
    room.docYdoc.destroy();
    room.slidesYdoc.destroy();
    baseDoc.destroy();
    baseSlides.destroy();
    clientDoc.destroy();
    clientSlides.destroy();
    restartedDoc.destroy();
  });
});
