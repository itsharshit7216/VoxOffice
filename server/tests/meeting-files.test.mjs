import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as Y from 'yjs';
import {
  buildRoomSnapshot,
  effectiveCanEditDoc,
  isFileController,
  registerImportedMeetingFile,
} from '../dist/services/room.service.js';
import { revertYDocToSnapshot } from '../dist/services/yjsRevert.service.js';

function makeDocWithText(text) {
  const doc = new Y.Doc();
  const p = new Y.XmlElement('paragraph');
  const t = new Y.XmlText();
  t.insert(0, text);
  p.insert(0, [t]);
  doc.getXmlFragment('default').insert(0, [p]);
  return doc;
}

function makeRoom() {
  const docYdoc = makeDocWithText('Original meeting doc');
  const slidesYdoc = new Y.Doc();
  return {
    id: 'rm-files-1',
    code: 'FILE-1234',
    title: 'Design Review',
    agenda: '',
    hasPasscode: false,
    hostId: 'u-host',
    hostAuthUserId: 'a-host',
    status: 'ACTIVE',
    createdAt: Date.now(),
    endedAt: null,
    policies: {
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
    presenter: {
      presenterId: 'u-host',
      activeWorkspace: 'doc',
      activeSlideIndex: 0,
      syncVersion: 1,
    },
    participants: new Map([
      [
        'u-host',
        {
          id: 'u-host',
          authUserId: 'a-host',
          roomId: 'rm-files-1',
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
          online: true,
          joinedAt: 1,
        },
      ],
      [
        'u-member',
        {
          id: 'u-member',
          authUserId: 'a-member',
          roomId: 'rm-files-1',
          email: 'member@example.com',
          name: 'Priya',
          color: '#059669',
          role: 'EDITOR',
          canSpeak: true,
          forceMuted: false,
          isMuted: true,
          isSpeaking: false,
          audioLevel: 0,
          handRaised: false,
          handRaisedAt: null,
          canEditDoc: true,
          canEditSlide: true,
          online: true,
          joinedAt: 2,
        },
      ],
    ]),
    waitingRoom: new Map(),
    waitingSockets: new Map(),
    connections: new Map(),
    remoteOnline: new Map(),
    remotePresenceTs: new Map(),
    pendingDisconnectTimers: new Map(),
    participantsSyncedAt: Date.now(),
    chat: [],
    auditLogs: [],
    pendingFileChanges: new Map(),
    commitHistory: [],
    files: new Map(),
    docYdoc,
    slidesYdoc,
    saveTimer: null,
    emptySince: null,
    emptyCloseTimer: null,
    durationCloseTimer: null,
    lastMemberToken: '',
    memberTokens: new Map(),
  };
}

describe('meeting files saving and per-file controller permissions', () => {
  it('saves previous doc, records importer as Controller with approval required, and exposes all files to everyone', async () => {
    const room = makeRoom();
    const host = room.participants.get('u-host');
    const member = room.participants.get('u-member');

    const prevBytes = Y.encodeStateAsUpdate(room.docYdoc);
    const importedDoc = makeDocWithText('Priya imported literature review');
    const importedBytes = Y.encodeStateAsUpdate(importedDoc);
    revertYDocToSnapshot(room.docYdoc, 'doc', importedBytes, 'docx-import');

    const saved = await registerImportedMeetingFile({
      room,
      workspace: 'doc',
      actor: member,
      fileName: 'Literature_Review.docx',
      prevStateBytes: prevBytes,
      newStateBytes: importedBytes,
    });

    assert.equal(saved.title, 'Literature_Review');
    assert.equal(saved.ownerId, member.id);
    assert.equal(saved.controllerId, member.id);
    assert.equal(saved.shareSettings.requireApproval, true);
    assert.equal(room.presenter.activeDocFileId, saved.id);

    // Every participant sees ALL saved meeting files in their snapshot
    const hostSnap = buildRoomSnapshot(room, host);
    const memberSnap = buildRoomSnapshot(room, member);
    assert.equal(hostSnap.meetingFiles.length, 3); // default doc, default slides, imported doc
    assert.equal(memberSnap.meetingFiles.length, 3);
    assert.ok(hostSnap.meetingFiles.some((f) => f.title === 'Literature_Review'));

    // Priya is Controller of her imported file; Host must request permission to commit to it
    assert.equal(isFileController(room, member, 'doc'), true);
    assert.equal(isFileController(room, host, 'doc'), false);
    assert.equal(effectiveCanEditDoc(room, member), true);
    assert.equal(effectiveCanEditDoc(room, host), false);

    // Switching back to original default doc restores original text without mixing
    const origFile = Array.from(room.files.values()).find(
      (f) => f.workspace === 'doc' && f.id !== saved.id
    );
    assert.ok(origFile);
    revertYDocToSnapshot(room.docYdoc, 'doc', origFile.stateBytes, 'file-switch');
    const xml = room.docYdoc.getXmlFragment('default').toString();
    assert.ok(xml.includes('Original meeting doc'));
    assert.equal(xml.includes('Priya imported literature review'), false);
  });
});
