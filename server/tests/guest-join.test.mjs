import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import { createApp } from '../dist/createApp.js';
import {
  buildRoomSnapshot,
  getGuestRoomInfo,
  getOrLoadRoomById,
  handleActiveSocketConnection,
  joinMeetingRoomAsGuest,
  mergeRoomParticipantsFromDb,
  updatePreJoinDetails,
  verifySessionToken,
} from '../dist/services/room.service.js';
import { consumeWsTicket } from '../dist/services/wsTicket.service.js';

function createTrackedFakeSb(roomId, code, participants, options = {}) {
  const dbWrites = {
    participantsUpserts: [],
    chatInserts: [],
    auditInserts: [],
    meetingFileUpserts: [],
    roomUpdates: [],
  };

  const roomRow = {
    id: roomId,
    code,
    title: options.title || 'Guest Link Meeting',
    agenda: options.agenda || 'Weekly sync',
    has_passcode: Boolean(options.hasPasscode),
    host_user_id: 'auth-host',
    host_participant_id: 'usr-host',
    status: options.status || 'ACTIVE',
    created_at: new Date(1000).toISOString(),
    ended_at: options.status === 'ENDED' ? new Date(5000).toISOString() : null,
    policies_json: {
      waitingRoomEnabled: Boolean(options.waitingRoomEnabled),
      isLocked: Boolean(options.isLocked),
      allowSelfUnmute: true,
      docLocked: false,
      slidesLocked: false,
      lockFreeRoam: false,
      priorityAudioDucking: true,
      allowParticipantTools: true,
      toolsPermissionOverrides: {},
      ...(options.policies || {}),
    },
    presenter_json: {
      presenterId: 'usr-host',
      activeWorkspace: 'doc',
      activeSlideIndex: 0,
      syncVersion: 1,
    },
  };

  const doc = new Y.Doc();
  doc.getText('content').insert(0, 'Hello Guest');
  const snapshot = {
    room_id: roomId,
    doc_state_b64: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
    slides_state_b64: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
  };
  doc.destroy();

  const sb = {
    dbWrites,
    async rpc(fn) {
      if (fn === 'get_room_passcode_hash') {
        return { data: options.passcodeHash || null, error: null };
      }
      return { data: null, error: null };
    },
    from(table) {
      let maybeSingle = false;
      const chain = {
        select() { return chain; },
        eq() { return chain; },
        ilike() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle() {
          maybeSingle = true;
          return chain;
        },
        async upsert(payload) {
          if (table === 'participants') dbWrites.participantsUpserts.push(payload);
          if (table === 'meeting_files') dbWrites.meetingFileUpserts.push(payload);
          return { data: null, error: null };
        },
        async insert(payload) {
          if (table === 'chat_messages') dbWrites.chatInserts.push(payload);
          if (table === 'audit_logs') dbWrites.auditInserts.push(payload);
          return { data: null, error: null };
        },
        async delete() {
          return { data: null, error: null };
        },
        update(payload) {
          if (table === 'rooms') dbWrites.roomUpdates.push(payload);
          return { async eq() { return { data: null, error: null }; } };
        },
        then(resolve, reject) {
          Promise.resolve()
            .then(() => {
              if (table === 'rooms') return { data: maybeSingle ? roomRow : [roomRow], error: null };
              if (table === 'room_documents') return { data: snapshot, error: null };
              if (table === 'participants') return { data: participants, error: null };
              return { data: [], error: null };
            })
            .then(resolve, reject);
        },
      };
      return chain;
    },
  };

  return sb;
}

function makeHostParticipant(roomId) {
  return {
    id: 'usr-host',
    room_id: roomId,
    user_id: 'auth-host',
    email: 'host@example.com',
    name: 'Host User',
    color: '#2563eb',
    role: 'HOST',
    can_speak: true,
    force_muted: false,
    can_edit_doc: true,
    can_edit_slide: true,
    joined_at: new Date(1000).toISOString(),
  };
}

function cleanupRoom(room) {
  if (!room) return;
  if (room.emptyCloseTimer) clearTimeout(room.emptyCloseTimer);
  if (room.durationCloseTimer) clearTimeout(room.durationCloseTimer);
  if (room.saveTimer) clearTimeout(room.saveTimer);
  room.docAwareness.destroy();
  room.slidesAwareness.destroy();
  room.docYdoc.destroy();
  room.slidesYdoc.destroy();
}

describe('Guest join without account', () => {
  it('returns minimal redacted public metadata from getGuestRoomInfo', async () => {
    const roomId = `rm-gst-info-${Date.now()}`;
    const code = 'GST-1001';
    const sb = createTrackedFakeSb(roomId, code, [makeHostParticipant(roomId)], {
      hasPasscode: true,
      waitingRoomEnabled: true,
    });
    const room = await getOrLoadRoomById(sb, roomId, '');
    try {
      const info = await getGuestRoomInfo(sb, code.toLowerCase());
      assert.deepEqual(info, {
        code,
        title: 'Guest Link Meeting',
        agenda: 'Weekly sync',
        status: 'ACTIVE',
        hasPasscode: true,
        waitingRoomEnabled: true,
        isLocked: false,
        isFull: false,
      });
      assert.equal('participants' in info, false);
      assert.equal('hostAuthUserId' in info, false);
      assert.equal('chat' in info, false);
      assert.equal('auditLogs' in info, false);
      assert.equal('meetingFiles' in info, false);
    } finally {
      cleanupRoom(room);
    }
  });

  it('enforces ended (410), locked (423), full (409), passcode (401), and empty name (400) guards', async () => {
    const ts = Date.now();
    const endedId = `rm-gst-end-${ts}`;
    const lockedId = `rm-gst-lck-${ts}`;
    const fullId = `rm-gst-ful-${ts}`;
    const passId = `rm-gst-pwd-${ts}`;

    const endedSb = createTrackedFakeSb(endedId, 'GST-2001', [makeHostParticipant(endedId)], { status: 'ENDED' });
    const lockedSb = createTrackedFakeSb(lockedId, 'GST-2002', [makeHostParticipant(lockedId)], { isLocked: true });
    const fullParts = Array.from({ length: 12 }, (_, idx) => ({
      ...makeHostParticipant(fullId),
      id: idx === 0 ? 'usr-host' : `usr-m-${idx}`,
      user_id: idx === 0 ? 'auth-host' : `auth-m-${idx}`,
      role: idx === 0 ? 'HOST' : 'EDITOR',
    }));
    const fullSb = createTrackedFakeSb(fullId, 'GST-2003', fullParts);
    const passSb = createTrackedFakeSb(passId, 'GST-2004', [makeHostParticipant(passId)], {
      hasPasscode: true,
      passcodeHash: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', // sha256("hello")
    });

    const rooms = await Promise.all([
      getOrLoadRoomById(endedSb, endedId, ''),
      getOrLoadRoomById(lockedSb, lockedId, ''),
      getOrLoadRoomById(fullSb, fullId, ''),
      getOrLoadRoomById(passSb, passId, ''),
    ]);

    try {
      const badName = await joinMeetingRoomAsGuest({ sb: lockedSb, code: 'GST-2002', displayName: '   ' });
      assert.equal(badName.status, 'ERROR');
      assert.equal(badName.code, 400);

      const ended = await joinMeetingRoomAsGuest({ sb: endedSb, code: 'GST-2001', displayName: 'Alex' });
      assert.equal(ended.status, 'ERROR');
      assert.equal(ended.code, 410);

      const locked = await joinMeetingRoomAsGuest({ sb: lockedSb, code: 'GST-2002', displayName: 'Alex' });
      assert.equal(locked.status, 'ERROR');
      assert.equal(locked.code, 423);

      const full = await joinMeetingRoomAsGuest({ sb: fullSb, code: 'GST-2003', displayName: 'Alex' });
      assert.equal(full.status, 'ERROR');
      assert.equal(full.code, 409);

      const noPass = await joinMeetingRoomAsGuest({ sb: passSb, code: 'GST-2004', displayName: 'Alex' });
      assert.equal(noPass.status, 'ERROR');
      assert.equal(noPass.code, 401);

      const wrongPass = await joinMeetingRoomAsGuest({ sb: passSb, code: 'GST-2004', displayName: 'Alex', passcode: 'wrong' });
      assert.equal(wrongPass.status, 'ERROR');
      assert.equal(wrongPass.code, 401);

      const okPass = await joinMeetingRoomAsGuest({ sb: passSb, code: 'GST-2004', displayName: 'Alex', passcode: 'hello' });
      assert.equal(okPass.status, 'ACTIVE');
      assert.equal(okPass.participant.isGuest, true);
      assert.ok(okPass.participant.id.startsWith('gst-'));
      assert.ok(okPass.participant.authUserId.startsWith('guest:'));
    } finally {
      rooms.forEach(cleanupRoom);
    }
  });

  it('keeps guest in memory across DB syncs, guards all FK writes, allows display rename only, and supports waiting room', async () => {
    const roomId = `rm-gst-ok-${Date.now()}`;
    const code = 'GST-3001';
    const sb = createTrackedFakeSb(roomId, code, [makeHostParticipant(roomId)]);
    const room = await getOrLoadRoomById(sb, roomId, '');
    sb.dbWrites.participantsUpserts.length = 0;
    sb.dbWrites.auditInserts.length = 0;

    try {
      const joined = await joinMeetingRoomAsGuest({ sb, code, displayName: 'Jordan Guest' });
      assert.equal(joined.status, 'ACTIVE');
      const payload = verifySessionToken(joined.token);
      assert.equal(payload?.guest, true);
      assert.equal(payload?.authUserId, joined.participant.authUserId);
      assert.equal(joined.participant.role, 'EDITOR');
      assert.equal(joined.participant.email, '');

      // Zero non-UUID inserts into participants; audit log uses actor_user_id: null
      assert.equal(sb.dbWrites.participantsUpserts.length, 0);
      assert.ok(sb.dbWrites.auditInserts.length >= 1);
      assert.equal(sb.dbWrites.auditInserts[0].actor_user_id, null);

      // Snapshot redacts emails, waiting room, audit logs, and bannedUserIds from guest
      const guestSnap = buildRoomSnapshot(room, joined.participant);
      const hostView = guestSnap.participants.find((p) => p.id === 'usr-host');
      assert.equal(hostView?.email, '');
      assert.equal(guestSnap.auditLogs.length, 0);
      assert.equal(guestSnap.waitingRoom.length, 0);

      // DB participant refresh preserves in-memory guest
      mergeRoomParticipantsFromDb(room, [
        {
          id: 'usr-host',
          authUserId: 'auth-host',
          roomId,
          email: 'host@example.com',
          name: 'Host User',
          color: '#2563eb',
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
          joinedAt: 1000,
        },
      ]);
      assert.ok(room.participants.has(joined.participant.id));

      // Guest can rename self without DB upsert, cannot rename meeting title
      const titleAttempt = await updatePreJoinDetails({
        sb: null,
        memberToken: '',
        authUserId: joined.participant.authUserId,
        code,
        roomToken: joined.token,
        title: 'Hacked Title',
      });
      assert.equal(titleAttempt.status, 'ERROR');
      assert.equal(titleAttempt.code, 403);

      const nameOk = await updatePreJoinDetails({
        sb: null,
        memberToken: '',
        authUserId: joined.participant.authUserId,
        code,
        roomToken: joined.token,
        displayName: 'Jordan Renamed',
      });
      assert.equal(nameOk.status, 'OK');
      assert.equal(nameOk.participant.name, 'Jordan Renamed');
      assert.equal(sb.dbWrites.participantsUpserts.length, 0);
    } finally {
      cleanupRoom(room);
    }
  });

  it('supports waiting-room admission, chat without DB FK insert, and blocks guest file/role escalation over WS', { timeout: 10_000 }, async () => {
    const roomId = `rm-gst-ws-${Date.now()}`;
    const code = 'GST-4001';
    const sb = createTrackedFakeSb(roomId, code, [makeHostParticipant(roomId)], {
      waitingRoomEnabled: true,
    });
    const room = await getOrLoadRoomById(sb, roomId, '');
    sb.dbWrites.participantsUpserts.length = 0;
    sb.dbWrites.chatInserts.length = 0;

    // Guest enters waiting room
    const waiting = await joinMeetingRoomAsGuest({ sb, code, displayName: 'Waiting Guest' });
    assert.equal(waiting.status, 'WAITING');
    assert.equal(verifySessionToken(waiting.ticketToken)?.guest, true);
    assert.equal(room.waitingRoom.get(waiting.waitId)?.isGuest, true);

    const server = http.createServer();
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws) => {
      void handleActiveSocketConnection(
        ws,
        {
          userId: 'usr-host',
          authUserId: 'auth-host',
          roomId,
          roomCode: code,
          email: 'host@example.com',
          name: 'Host User',
          waiting: false,
        },
        ''
      );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    const hostWs = new WebSocket(`ws://127.0.0.1:${port}/host`);
    await new Promise((r) => hostWs.once('open', r));
    await new Promise((r) => setTimeout(r, 80));

    // Host admits waiting guest -> admitted into memory with isGuest: true, zero DB participant upsert
    hostWs.send(JSON.stringify({ type: 'HOST_ACTION', action: 'ADMIT_WAITING', waitId: waiting.waitId }));
    await new Promise((r) => setTimeout(r, 80));

    const admittedGuest = Array.from(room.participants.values()).find((p) => p.isGuest);
    assert.ok(admittedGuest);
    assert.ok(admittedGuest.id.startsWith('gst-'));
    assert.equal(sb.dbWrites.participantsUpserts.length, 0);

    // Host cannot promote guest to CO_HOST or transfer HOST
    hostWs.send(JSON.stringify({ type: 'HOST_ACTION', action: 'PARTICIPANT_ROLE', targetUserId: admittedGuest.id, role: 'CO_HOST' }));
    hostWs.send(JSON.stringify({ type: 'HOST_ACTION', action: 'TRANSFER_HOST', targetUserId: admittedGuest.id }));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(admittedGuest.role, 'EDITOR');
    assert.equal(room.hostId, 'usr-host');

    // Connect guest socket and verify chat broadcasts in memory without DB insert
    const guestNotices = [];
    const sawChat = new Promise((resolve) => {
      hostWs.on('message', (data, isBinary) => {
        if (isBinary) return;
        const msg = JSON.parse(data.toString());
        if (msg.type === 'CHAT_MESSAGE' && msg.message?.content === 'Hi from guest') {
          resolve(msg.message);
        }
      });
    });

    const server2 = http.createServer();
    const wss2 = new WebSocketServer({ server: server2 });
    wss2.on('connection', (ws) => {
      void handleActiveSocketConnection(
        ws,
        {
          userId: admittedGuest.id,
          authUserId: admittedGuest.authUserId,
          roomId,
          roomCode: code,
          email: '',
          name: admittedGuest.name,
          guest: true,
          waiting: false,
        },
        ''
      );
    });
    await new Promise((r) => server2.listen(0, '127.0.0.1', r));
    const guestLiveWs = new WebSocket(`ws://127.0.0.1:${server2.address().port}/`);
    guestLiveWs.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = JSON.parse(data.toString());
      if (msg.type === 'HOST_NOTICE') guestNotices.push(msg.message);
    });
    await new Promise((r) => guestLiveWs.once('open', r));
    await new Promise((r) => setTimeout(r, 80));

    guestLiveWs.send(JSON.stringify({ type: 'CHAT_SEND', content: 'Hi from guest' }));
    guestLiveWs.send(JSON.stringify({ type: 'CREATE_MEETING_FILE', workspace: 'doc', title: 'Blocked' }));
    const receivedChat = await sawChat;
    await new Promise((r) => setTimeout(r, 80));

    assert.equal(receivedChat.senderId, admittedGuest.id);
    assert.equal(sb.dbWrites.chatInserts.length, 0);
    assert.ok(guestNotices.some((m) => /sign in/i.test(m)));

    guestLiveWs.close();
    hostWs.close();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => wss2.close(r));
    await new Promise((r) => server.close(r));
    await new Promise((r) => server2.close(r));
    cleanupRoom(room);
  });

  it('serves guest HTTP endpoints (ws-ticket, session, prejoin, export) and blocks guest imports / room creation', async () => {
    const roomId = `rm-gst-http-${Date.now()}`;
    const code = 'GST-5001';
    const sb = createTrackedFakeSb(roomId, code, [makeHostParticipant(roomId)]);
    const room = await getOrLoadRoomById(sb, roomId, '');

    const app = createApp();
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      const infoRes = await fetch(`${base}/api/rooms/${code}/guest-info`);
      assert.equal(infoRes.status, 200);
      const info = await infoRes.json();
      assert.equal(info.code, code);
      assert.equal('participants' in info, false);

      const joinRes = await fetch(`${base}/api/rooms/${code}/guest-join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'HTTP Guest' }),
      });
      assert.equal(joinRes.status, 200);
      const joinData = await joinRes.json();
      assert.equal(joinData.status, 'ACTIVE');
      const guestToken = joinData.token;

      // ws-ticket mints single-use ticket with empty Supabase authToken
      const ticketRes = await fetch(`${base}/api/rooms/ws-ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-room-token': guestToken },
        body: JSON.stringify({ roomToken: guestToken }),
      });
      assert.equal(ticketRes.status, 200);
      const { ticket } = await ticketRes.json();
      const consumed = await consumeWsTicket(ticket);
      assert.equal(consumed?.authToken, '');
      assert.equal(consumed?.authUserId, joinData.room.participants.find((p) => p.id === joinData.participantId).authUserId);

      // session validation works with x-room-token only
      const sessRes = await fetch(`${base}/api/rooms/${code}/session`, {
        headers: { 'x-room-token': guestToken },
      });
      assert.equal(sessRes.status, 200);

      // prejoin display name rename works, title rename rejected (403)
      const badTitle = await fetch(`${base}/api/rooms/${code}/prejoin`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-room-token': guestToken },
        body: JSON.stringify({ title: 'Should Fail' }),
      });
      assert.equal(badTitle.status, 403);

      const okName = await fetch(`${base}/api/rooms/${code}/prejoin`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'x-room-token': guestToken },
        body: JSON.stringify({ displayName: 'Updated Guest' }),
      });
      assert.equal(okName.status, 200);

      // export .docx and .pptx work for active guest
      const docxRes = await fetch(`${base}/api/rooms/${code}/export/docx`, {
        headers: { 'x-room-token': guestToken },
      });
      assert.equal(docxRes.status, 200);
      assert.ok((await docxRes.arrayBuffer()).byteLength > 100);

      const pptxRes = await fetch(`${base}/api/rooms/${code}/export/pptx`, {
        headers: { 'x-room-token': guestToken },
      });
      assert.equal(pptxRes.status, 200);
      assert.ok((await pptxRes.arrayBuffer()).byteLength > 100);

      // import .docx is blocked for guest (403)
      const form = new FormData();
      form.append('file', new Blob(['dummy'], { type: 'application/octet-stream' }), 'test.docx');
      const importRes = await fetch(`${base}/api/rooms/${code}/import/docx`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${guestToken}` },
        body: form,
      });
      assert.equal(importRes.status, 403);

      // authenticated-only endpoints still reject guest / missing Supabase Auth (401)
      const createRes = await fetch(`${base}/api/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-room-token': guestToken },
        body: JSON.stringify({ title: 'Nope' }),
      });
      assert.equal(createRes.status, 401);
    } finally {
      await new Promise((r) => server.close(r));
      cleanupRoom(room);
    }
  });
});
