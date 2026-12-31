import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as Y from 'yjs';

// Safe dummy test env vars before importing server modules
process.env.NODE_ENV = 'test';
process.env.VOXBOARD_SECRET =
  process.env.VOXBOARD_SECRET && process.env.VOXBOARD_SECRET.length >= 24
    ? process.env.VOXBOARD_SECRET
    : 'ci-test-voxboard-secret-key-minimum-32-chars';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example-test.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_ci_test_placeholder';
process.env.REDIS_URL = '';
process.env.REDIS_HOST = '';
process.env.REDIS_PASSWORD = '';

const { revertYDocToSnapshot } = await import('../dist/services/yjsRevert.service.js');
const {
  effectiveCanEditDoc,
  effectiveCanEditSlides,
  getFileController,
  isFileController,
  releaseFileController,
} = await import('../dist/services/room.service.js');

describe('Controller-based collaboration and CRDT Undo', () => {
  it('reverts a Word Y.XmlFragment to exact previous state and syncs to peers', () => {
    const serverDoc = new Y.Doc();
    const peerDoc = new Y.Doc();

    const frag = serverDoc.getXmlFragment('default');
    const p1 = new Y.XmlElement('paragraph');
    const t1 = new Y.XmlText();
    t1.applyDelta([{ insert: 'Initial ' }, { insert: 'heading', attributes: { bold: true } }]);
    p1.insert(0, [t1]);
    frag.insert(0, [p1]);

    // Sync initial state to peer and capture snapshot before approved commit
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(serverDoc));
    const prevSnapshot = Y.encodeStateAsUpdate(serverDoc);

    // Apply approved participant commit and sync to peer
    const committedDoc = new Y.Doc();
    Y.applyUpdate(committedDoc, prevSnapshot);
    const baseVec = Y.encodeStateVector(serverDoc);
    const extra = new Y.XmlElement('paragraph');
    const extraText = new Y.XmlText();
    extraText.insert(0, 'Unwanted committed paragraph');
    extra.insert(0, [extraText]);
    committedDoc.getXmlFragment('default').insert(1, [extra]);
    const commitDelta = Y.encodeStateAsUpdate(committedDoc, baseVec);

    Y.applyUpdate(serverDoc, commitDelta, 'approval');
    Y.applyUpdate(peerDoc, commitDelta);
    assert.equal(serverDoc.getXmlFragment('default').length, 2);
    assert.equal(peerDoc.getXmlFragment('default').length, 2);

    // Capture update emitted by revertYDocToSnapshot and broadcast to peer
    let revertUpdate = null;
    serverDoc.on('update', (u, origin) => {
      if (origin === 'undo') revertUpdate = u;
    });
    revertYDocToSnapshot(serverDoc, 'doc', prevSnapshot);
    assert.ok(revertUpdate, 'Expected undo transaction to emit a Yjs update');
    Y.applyUpdate(peerDoc, revertUpdate);

    assert.equal(serverDoc.getXmlFragment('default').length, 1);
    assert.equal(peerDoc.getXmlFragment('default').length, 1);
    const restoredText = peerDoc.getXmlFragment('default').get(0).get(0).toDelta();
    assert.deepEqual(restoredText, [
      { insert: 'Initial ' },
      { insert: 'heading', attributes: { bold: true } },
    ]);
  });

  it('reverts Slides Y.Array/Y.Map cleanly and syncs to peers', () => {
    const serverDoc = new Y.Doc();
    const peerDoc = new Y.Doc();

    const makeSlide = (id, title) => {
      const m = new Y.Map();
      m.set('id', id);
      m.set('title', title);
      const order = new Y.Array();
      order.push(['el-1']);
      m.set('elementOrder', order);
      const els = new Y.Map();
      const el = new Y.Map();
      el.set('id', 'el-1');
      el.set('text', `Text for ${title}`);
      els.set('el-1', el);
      m.set('elementsMap', els);
      return m;
    };

    serverDoc.getMap('slidesMap').set('s1', makeSlide('s1', 'Slide One'));
    serverDoc.getArray('slideOrder').push(['s1']);
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(serverDoc));

    const prevSnapshot = Y.encodeStateAsUpdate(serverDoc);

    // Add a second slide as an approved commit
    const baseVec = Y.encodeStateVector(serverDoc);
    const draft = new Y.Doc();
    Y.applyUpdate(draft, prevSnapshot);
    draft.getMap('slidesMap').set('s2', makeSlide('s2', 'Slide Two'));
    draft.getArray('slideOrder').push(['s2']);
    const delta = Y.encodeStateAsUpdate(draft, baseVec);
    Y.applyUpdate(serverDoc, delta, 'approval');
    Y.applyUpdate(peerDoc, delta);
    assert.deepEqual(peerDoc.getArray('slideOrder').toArray(), ['s1', 's2']);

    let revertUpdate = null;
    serverDoc.on('update', (u, origin) => {
      if (origin === 'undo') revertUpdate = u;
    });
    revertYDocToSnapshot(serverDoc, 'slides', prevSnapshot);
    assert.ok(revertUpdate);
    Y.applyUpdate(peerDoc, revertUpdate);

    assert.deepEqual(serverDoc.getArray('slideOrder').toArray(), ['s1']);
    assert.deepEqual(peerDoc.getArray('slideOrder').toArray(), ['s1']);
    assert.equal(peerDoc.getMap('slidesMap').get('s2'), undefined);
    assert.equal(peerDoc.getMap('slidesMap').get('s1').get('title'), 'Slide One');
  });

  it('persists Controller authority by id or authUserId even after stopping share', () => {
    const controller = {
      id: 'p-ctrl-1',
      authUserId: 'auth-ctrl',
      roomId: 'r-1',
      email: 'c@example.com',
      name: 'Controller',
      color: '#7c5dfa',
      role: 'VIEWER',
      canSpeak: true,
      forceMuted: false,
      isMuted: true,
      isSpeaking: false,
      audioLevel: 0,
      handRaised: false,
      handRaisedAt: null,
      canEditDoc: false,
      canEditSlide: false,
      online: true,
      joinedAt: 1,
    };
    const otherEditor = { ...controller, id: 'p-other', authUserId: 'auth-other', role: 'EDITOR', canEditDoc: true, canEditSlide: true };

    const room = {
      id: 'r-1',
      status: 'ACTIVE',
      policies: {
        waitingRoomEnabled: false,
        isLocked: false,
        allowSelfUnmute: true,
        docLocked: true,
        slidesLocked: true,
        lockFreeRoam: false,
        priorityAudioDucking: true,
        allowParticipantTools: true,
      },
      presenter: {
        presenterId: 'p-ctrl-1',
        controllerId: 'p-ctrl-1',
        controllerAuthUserId: 'auth-ctrl',
        controllerName: 'Controller',
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 3,
        isSharing: false,
        shareSettings: { editMode: 'all', allowedEditorIds: [], requireApproval: true, autoApprovedEditorIds: [] },
      },
    };

    assert.equal(isFileController(room, controller, 'doc'), true);
    assert.equal(isFileController(room, { ...controller, id: 'p-ctrl-reconnected' }, 'doc'), true);
    assert.equal(isFileController(room, controller, 'slides'), false);
    assert.equal(isFileController(room, otherEditor, 'doc'), false);
    // Word Controller keeps live edit rights only on Word — NOT on locked Slides.
    assert.equal(effectiveCanEditDoc(room, controller), true);
    assert.equal(effectiveCanEditSlides(room, controller), false);
    assert.equal(effectiveCanEditDoc(room, otherEditor), false);

    // Separate Controllers per file: otherEditor controls Slides while controller controls Word.
    const dualRoom = {
      ...room,
      presenter: {
        ...room.presenter,
        fileControllers: {
          doc: {
            controllerId: controller.id,
            controllerAuthUserId: controller.authUserId,
            controllerName: controller.name,
          },
          slides: {
            controllerId: otherEditor.id,
            controllerAuthUserId: otherEditor.authUserId,
            controllerName: otherEditor.name,
          },
        },
      },
    };
    assert.equal(isFileController(dualRoom, controller, 'doc'), true);
    assert.equal(isFileController(dualRoom, controller, 'slides'), false);
    assert.equal(isFileController(dualRoom, otherEditor, 'slides'), true);
    assert.equal(isFileController(dualRoom, otherEditor, 'doc'), false);
    assert.equal(effectiveCanEditDoc(dualRoom, controller), true);
    assert.equal(effectiveCanEditSlides(dualRoom, controller), false);
    assert.equal(effectiveCanEditSlides(dualRoom, otherEditor), true);
    assert.equal(effectiveCanEditDoc(dualRoom, otherEditor), false);

    // Stopping share on Word releases Word's Controller so another user can become Controller,
    // while keeping Slides' Controller untouched.
    releaseFileController(dualRoom.presenter, 'doc');
    assert.equal(getFileController(dualRoom.presenter, 'doc'), null);
    assert.equal(isFileController(dualRoom, controller, 'doc'), false);
    assert.equal(isFileController(dualRoom, otherEditor, 'doc'), false);
    assert.equal(dualRoom.presenter.isSharing, false);
    assert.equal(isFileController(dualRoom, otherEditor, 'slides'), true);
    assert.equal(getFileController(dualRoom.presenter, 'slides')?.controllerId, otherEditor.id);
  });
});
