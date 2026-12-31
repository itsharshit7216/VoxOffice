import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as Y from 'yjs';
import {
  getOrLoadRoomById,
  joinMeetingRoom,
  MAX_ROOM_PARTICIPANTS,
} from '../dist/services/room.service.js';

function createFakeSb(roomId, code, participants) {
  const roomRow = {
    id: roomId,
    code,
    title: 'Capacity Test Room',
    agenda: '',
    has_passcode: false,
    host_user_id: 'auth-0',
    host_participant_id: 'usr-0',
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
      presenterId: 'usr-0',
      activeWorkspace: 'doc',
      activeSlideIndex: 0,
      syncVersion: 1,
    },
  };

  const doc = new Y.Doc();
  doc.getText('content').insert(0, 'Capacity');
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

describe('Room participant limit enforcement', () => {
  it('defaults to 12 participants, rejects the 13th with 409, and lets existing users rejoin', async () => {
    assert.equal(MAX_ROOM_PARTICIPANTS, 12);
    const roomId = `rm-cap-${Date.now()}`;
    const code = 'CAPA-1212';
    const participants = Array.from({ length: MAX_ROOM_PARTICIPANTS }, (_, i) => ({
      id: `usr-${i}`,
      room_id: roomId,
      user_id: `auth-${i}`,
      email: `u${i}@example.com`,
      name: `User ${i}`,
      color: '#2563eb',
      role: i === 0 ? 'HOST' : 'EDITOR',
      can_speak: true,
      force_muted: false,
      can_edit_doc: true,
      can_edit_slide: true,
      joined_at: new Date(1000 + i).toISOString(),
    }));
    const sb = createFakeSb(roomId, code, participants);

    const room = await getOrLoadRoomById(sb, roomId, '');
    assert.ok(room);

    try {
      // 13th distinct user is rejected with 409 Conflict
      const rejected = await joinMeetingRoom({
        sb,
        memberToken: '',
        authUser: { userId: 'auth-12', email: 'u12@example.com', name: 'User 12' },
        code,
      });
      assert.equal(rejected.status, 'ERROR');
      assert.equal(rejected.code, 409);
      assert.match(rejected.error, /full/i);

      // Existing participant can still rejoin even when room is at 12/12
      const rejoin = await joinMeetingRoom({
        sb,
        memberToken: '',
        authUser: { userId: 'auth-3', email: 'u3@example.com', name: 'User 3' },
        code,
      });
      assert.equal(rejoin.status, 'ACTIVE');
      assert.equal(rejoin.participant.id, 'usr-3');
    } finally {
      if (room.emptyCloseTimer) clearTimeout(room.emptyCloseTimer);
      if (room.durationCloseTimer) clearTimeout(room.durationCloseTimer);
      room.docAwareness.destroy();
      room.slidesAwareness.destroy();
      room.docYdoc.destroy();
      room.slidesYdoc.destroy();
    }
  });
});
