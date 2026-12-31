import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyRemotePresenceEvent,
  isParticipantOnline,
  markParticipantOffline,
  mergeRoomParticipantsFromDb,
  REMOTE_PRESENCE_TTL_MS,
} from '../dist/services/room.service.js';

function makeParticipant(overrides = {}) {
  return {
    id: 'usr-host',
    authUserId: 'auth-host',
    roomId: 'rm-1',
    email: 'host@example.com',
    name: 'Host',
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
    ...overrides,
  };
}

function makeRoomState(participants = [], connectedIds = []) {
  return {
    id: 'rm-1',
    participants: new Map(participants.map((p) => [p.id, p])),
    connections: new Map(connectedIds.map((id) => [id, { ws: {} }])),
    remoteOnline: new Map(),
  };
}

describe('Participant DB merge and cross-instance presence sync', () => {
  it('merges newly joined DB participants without losing live host state', () => {
    const host = makeParticipant({
      id: 'usr-host',
      online: true,
      isMuted: false,
      isSpeaking: true,
      audioLevel: 62,
      handRaised: true,
      handRaisedAt: 2000,
    });
    const room = makeRoomState([host], ['usr-host']);

    const changed = mergeRoomParticipantsFromDb(
      room,
      [
        makeParticipant({ id: 'usr-host', online: false }),
        makeParticipant({
          id: 'usr-guest',
          authUserId: 'auth-guest',
          email: 'guest@example.com',
          name: 'Itsharsh',
          role: 'EDITOR',
          online: false,
          joinedAt: 2500,
        }),
      ],
      5000
    );

    assert.equal(changed, true);
    assert.equal(room.participants.size, 2);
    assert.equal(room.participants.get('usr-host').online, true);
    assert.equal(room.participants.get('usr-host').isMuted, false);
    assert.equal(room.participants.get('usr-host').isSpeaking, true);
    assert.equal(room.participants.get('usr-host').handRaised, true);
    assert.equal(room.participants.get('usr-guest').online, false);
    assert.equal(room.participants.get('usr-guest').name, 'Itsharsh');
  });

  it('tracks remote instance presence and expires stale timestamps', () => {
    const host = makeParticipant({ id: 'usr-host', online: false });
    const room = makeRoomState([host], []);

    const joined = applyRemotePresenceEvent(
      room,
      {
        userId: 'usr-guest',
        online: true,
        participant: makeParticipant({
          id: 'usr-guest',
          authUserId: 'auth-guest',
          name: 'Itsharsh',
          role: 'EDITOR',
        }),
      },
      10_000
    );

    assert.equal(joined.changed, true);
    assert.equal(joined.needsDbSync, false);
    assert.equal(room.participants.get('usr-guest').online, true);
    assert.equal(isParticipantOnline(room, 'usr-guest', 10_000), true);
    assert.equal(
      isParticipantOnline(room, 'usr-guest', 10_000 + REMOTE_PRESENCE_TTL_MS + 1),
      false
    );

    const left = applyRemotePresenceEvent(
      room,
      { userId: 'usr-guest', online: false },
      12_000
    );
    assert.equal(left.changed, true);
    assert.equal(room.participants.get('usr-guest').online, false);
  });

  it('keeps locally connected participants online even if a remote offline event arrives', () => {
    const host = makeParticipant({ id: 'usr-host', online: true });
    const room = makeRoomState([host], ['usr-host']);
    room.remoteOnline.set('usr-host', 10_000);

    const result = applyRemotePresenceEvent(
      room,
      { userId: 'usr-host', online: false },
      11_000
    );

    assert.equal(result.changed, false);
    assert.equal(room.participants.get('usr-host').online, true);
  });

  it('marks a departing participant offline immediately while allowing rejoin', () => {
    const guest = makeParticipant({
      id: 'usr-guest',
      authUserId: 'auth-guest',
      name: 'Itsharsh',
      role: 'EDITOR',
      online: true,
      isMuted: false,
      isVideoOn: true,
      isSpeaking: true,
      audioLevel: 48,
      handRaised: true,
      handRaisedAt: 5000,
    });
    const room = makeRoomState([guest], ['usr-guest']);
    room.remoteOnline.set('usr-guest', 10_000);

    const departed = markParticipantOffline(room, 'usr-guest', { clearRemote: true });
    assert.ok(departed);
    assert.equal(room.connections.has('usr-guest'), false);
    assert.equal(room.remoteOnline.has('usr-guest'), false);
    assert.equal(departed.online, false);
    assert.equal(departed.isMuted, true);
    assert.equal(departed.isVideoOn, false);
    assert.equal(departed.isSpeaking, false);
    assert.equal(departed.handRaised, false);

    // Rejoining flips them back to online cleanly
    const rejoined = applyRemotePresenceEvent(
      room,
      { userId: 'usr-guest', online: true },
      12_000
    );
    assert.equal(rejoined.changed, true);
    assert.equal(room.participants.get('usr-guest').online, true);
  });

  it('ignores stale cross-instance offline events older than current online presence', () => {
    const guest = makeParticipant({
      id: 'usr-guest',
      authUserId: 'auth-guest',
      name: 'Ram',
      role: 'EDITOR',
      online: false,
    });
    const room = {
      ...makeRoomState([guest], []),
      remotePresenceTs: new Map(),
    };
    assert.ok(REMOTE_PRESENCE_TTL_MS >= 90_000);

    applyRemotePresenceEvent(
      room,
      { userId: 'usr-guest', online: true, ts: 20_000 },
      20_000
    );
    assert.equal(room.participants.get('usr-guest').online, true);

    const stale = applyRemotePresenceEvent(
      room,
      { userId: 'usr-guest', online: false, ts: 15_000 },
      21_000
    );
    assert.equal(stale.changed, false);
    assert.equal(room.participants.get('usr-guest').online, true);

    const freshOffline = applyRemotePresenceEvent(
      room,
      { userId: 'usr-guest', online: false, ts: 25_000 },
      25_000
    );
    assert.equal(freshOffline.changed, true);
    assert.equal(room.participants.get('usr-guest').online, false);
  });
});
