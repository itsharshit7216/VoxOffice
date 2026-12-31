import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { WebSocket, WebSocketServer } from 'ws';
import * as Y from 'yjs';
import {
  buildRoomSnapshot,
  effectiveCanSpeak,
  getOrLoadRoomById,
  handleActiveSocketConnection,
  joinMeetingRoom,
} from '../dist/services/room.service.js';

function createFakeSb(roomId, code, participants, policiesOverride = {}) {
  const roomRow = {
    id: roomId,
    code,
    title: 'Host Control Test',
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
      ...policiesOverride,
    },
    presenter_json: {
      presenterId: 'usr-host',
      activeWorkspace: 'doc',
      activeSlideIndex: 0,
      syncVersion: 1,
    },
  };
  const doc = new Y.Doc();
  doc.getText('content').insert(0, 'HostControl');
  const snapshot = {
    room_id: roomId,
    doc_state_b64: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
    slides_state_b64: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'),
  };
  doc.destroy();

  return {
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
        async upsert() { return { data: null, error: null }; },
        async insert() { return { data: null, error: null }; },
        update() { return { async eq() { return { data: null, error: null }; } }; },
        then(resolve, reject) {
          Promise.resolve().then(() => {
            if (table === 'rooms') return { data: maybeSingle ? roomRow : [roomRow], error: null };
            if (table === 'room_documents') return { data: snapshot, error: null };
            if (table === 'participants') return { data: participants, error: null };
            return { data: [], error: null };
          }).then(resolve, reject);
        },
      };
      return chain;
    },
  };
}

describe('Host mute, remove/ban, and lock controls', () => {
  it('blocks new users when locked and blocks removed users from rejoining while redacting bannedUserIds', async () => {
    const roomId = `rm-hc-${Date.now()}`;
    const code = 'HOST-1001';
    const sb = createFakeSb(
      roomId,
      code,
      [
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
        {
          id: 'usr-guest',
          room_id: roomId,
          user_id: 'auth-guest',
          email: 'guest@example.com',
          name: 'Guest',
          color: '#059669',
          role: 'EDITOR',
          can_speak: true,
          force_muted: false,
          can_edit_doc: true,
          can_edit_slide: true,
          joined_at: new Date(2000).toISOString(),
        },
      ],
      { isLocked: true, bannedUserIds: ['auth-banned'] }
    );

    const room = await getOrLoadRoomById(sb, roomId, '');
    assert.ok(room);

    try {
      // Snapshot exposes bannedUserIds to host, redacts from non-controllers
      const hostSnap = buildRoomSnapshot(room, room.participants.get('usr-host'));
      const guestSnap = buildRoomSnapshot(room, room.participants.get('usr-guest'));
      assert.deepEqual(hostSnap.policies.bannedUserIds, ['auth-banned']);
      assert.equal(guestSnap.policies.bannedUserIds, undefined);

      // New user blocked by lock (423)
      const lockedRes = await joinMeetingRoom({
        sb,
        memberToken: '',
        authUser: { userId: 'auth-new', email: 'new@example.com', name: 'Newbie' },
        code,
      });
      assert.equal(lockedRes.status, 'ERROR');
      assert.equal(lockedRes.code, 423);

      // Removed/banned user blocked with 403 even after meeting is unlocked
      room.policies.isLocked = false;
      const bannedRes = await joinMeetingRoom({
        sb,
        memberToken: '',
        authUser: { userId: 'auth-banned', email: 'bad@example.com', name: 'Removed User' },
        code,
      });
      assert.equal(bannedRes.status, 'ERROR');
      assert.equal(bannedRes.code, 403);
      assert.match(bannedRes.error, /removed/i);

      // Force-muted user cannot speak
      const guest = room.participants.get('usr-guest');
      guest.forceMuted = true;
      assert.equal(effectiveCanSpeak(room, guest), false);
    } finally {
      if (room.emptyCloseTimer) clearTimeout(room.emptyCloseTimer);
      if (room.durationCloseTimer) clearTimeout(room.durationCloseTimer);
      room.docAwareness.destroy();
      room.slidesAwareness.destroy();
      room.docYdoc.destroy();
      room.slidesYdoc.destroy();
    }
  });

  it('sends FORCE_MUTED on MUTE_ALL even when allowSelfUnmute is true and bans kicked user over WebSocket', { timeout: 10_000 }, async () => {
    const roomId = `rm-hc-ws-${Date.now()}`;
    const code = 'HOST-1002';
    const sb = createFakeSb(roomId, code, [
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
      {
        id: 'usr-guest',
        room_id: roomId,
        user_id: 'auth-guest',
        email: 'guest@example.com',
        name: 'Guest',
        color: '#059669',
        role: 'EDITOR',
        can_speak: true,
        force_muted: false,
        can_edit_doc: true,
        can_edit_slide: true,
        joined_at: new Date(2000).toISOString(),
      },
    ]);

    const room = await getOrLoadRoomById(sb, roomId, '');
    assert.ok(room);

    const server = http.createServer();
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws, req) => {
      const uid = req.url?.includes('guest') ? 'usr-guest' : 'usr-host';
      const authId = uid === 'usr-guest' ? 'auth-guest' : 'auth-host';
      void handleActiveSocketConnection(
        ws,
        { userId: uid, authUserId: authId, roomId, email: `${uid}@example.com`, name: uid, role: uid === 'usr-host' ? 'HOST' : 'EDITOR', waiting: false },
        ''
      );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;

    const hostWs = new WebSocket(`ws://127.0.0.1:${port}/host`);
    const guestWs = new WebSocket(`ws://127.0.0.1:${port}/guest`);
    const guestEvents = [];
    const sawForceMute = new Promise((resolve) => {
      guestWs.on('message', (data, isBinary) => {
        if (isBinary) return;
        const msg = JSON.parse(data.toString());
        guestEvents.push(msg);
        if (msg.type === 'FORCE_MUTED') resolve(msg);
      });
    });
    const sawKicked = new Promise((resolve) => {
      guestWs.on('message', (data, isBinary) => {
        if (isBinary) return;
        const msg = JSON.parse(data.toString());
        if (msg.type === 'KICKED') resolve(msg);
      });
    });

    await Promise.all([
      new Promise((r) => hostWs.once('open', r)),
      new Promise((r) => guestWs.once('open', r)),
    ]);
    await new Promise((r) => setTimeout(r, 80));

    // Host clicks Mute all while allowSelfUnmute is true -> guest receives FORCE_MUTED
    hostWs.send(JSON.stringify({ type: 'HOST_ACTION', action: 'MUTE_ALL' }));
    const mutedEvent = await sawForceMute;
    assert.equal(mutedEvent.targetUserId, 'usr-guest');

    // Host removes guest -> guest receives KICKED and auth-guest is added to bannedUserIds
    hostWs.send(JSON.stringify({ type: 'HOST_ACTION', action: 'KICK_PARTICIPANT', targetUserId: 'usr-guest' }));
    await sawKicked;
    assert.ok(room.policies.bannedUserIds?.includes('auth-guest'));

    // Host unbans guest -> auth-guest removed from bannedUserIds
    hostWs.send(JSON.stringify({ type: 'HOST_ACTION', action: 'UNBAN_USER', authUserId: 'auth-guest' }));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(room.policies.bannedUserIds?.includes('auth-guest'), false);

    hostWs.close();
    guestWs.close();
    await new Promise((r) => wss.close(r));
    await new Promise((r) => server.close(r));
    if (room.emptyCloseTimer) clearTimeout(room.emptyCloseTimer);
    if (room.durationCloseTimer) clearTimeout(room.durationCloseTimer);
    room.docAwareness.destroy();
    room.slidesAwareness.destroy();
    room.docYdoc.destroy();
    room.slidesYdoc.destroy();
  });
});
