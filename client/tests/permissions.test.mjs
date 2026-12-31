import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const require = createRequire(path.join(clientDir, 'package.json'));
const esbuild = require('esbuild');

// Bundle pure TypeScript permission module in-memory (works on Node 20, 22, and 25 with zero extra deps)
const bundled = await esbuild.build({
  entryPoints: [path.join(clientDir, 'src/lib/permissions.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const code = bundled.outputFiles[0].text;
const perms = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const baseRoom = {
  id: 'rm-1',
  code: 'ABCD-2345',
  title: 'Test',
  agenda: '',
  hasPasscode: false,
  hostId: 'u-host',
  hostAuthUserId: 'a-host',
  status: 'ACTIVE',
  createdAt: 1,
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
  presenter: { presenterId: 'u-host', activeWorkspace: 'slides', activeSlideIndex: 0, syncVersion: 1 },
  participants: [],
  waitingRoom: [],
  chat: [],
  auditLogs: [],
};

const editor = {
  id: 'u-ed',
  authUserId: 'a-ed',
  roomId: 'rm-1',
  email: 'ed@example.com',
  name: 'Ed',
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
  joinedAt: 1,
};

describe('client permission helpers', () => {
  it('enforces room ended lock across all capabilities', () => {
    const ended = { ...baseRoom, status: 'ENDED' };
    assert.equal(perms.effectiveCanUseTools(ended, { ...editor, role: 'HOST' }), false);
    assert.equal(perms.effectiveCanEditDoc(ended, editor), false);
    assert.equal(perms.effectiveCanEditSlides(ended, editor), false);
    assert.equal(perms.effectiveCanSpeak(ended, editor), false);
  });

  it('respects per-participant tools override and host overrides', () => {
    const restricted = {
      ...baseRoom,
      policies: {
        ...baseRoom.policies,
        toolsPermissionOverrides: { 'a-ed': false },
      },
    };
    assert.equal(perms.effectiveCanUseTools(restricted, editor), false);
    assert.equal(perms.effectiveCanEditDoc(restricted, editor), false);
    assert.equal(perms.effectiveCanEditSlides(restricted, editor), false);
    assert.equal(perms.effectiveCanUseTools(restricted, { ...editor, role: 'HOST' }), true);
  });

  it('enforces force-mute and allowSelfUnmute policy', () => {
    assert.equal(perms.effectiveCanSpeak(baseRoom, { ...editor, forceMuted: true }), false);
    const mutedRoom = {
      ...baseRoom,
      policies: { ...baseRoom.policies, allowSelfUnmute: false },
    };
    assert.equal(perms.effectiveCanSpeak(mutedRoom, { ...editor, canSpeak: false }), false);
    assert.equal(perms.effectiveCanSpeak(mutedRoom, { ...editor, role: 'CO_HOST', canSpeak: false }), true);
  });

  it('enforces shared file editMode (all vs selected) and requireApproval workflow', () => {
    const viewer = { ...editor, id: 'u-view', authUserId: 'a-view', role: 'VIEWER', canEditDoc: false, canEditSlide: false };
    const sharer = { ...editor, id: 'u-sharer', authUserId: 'a-sharer', role: 'EDITOR' };

    const sharedAll = {
      ...baseRoom,
      presenter: {
        presenterId: sharer.id,
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 2,
        isSharing: true,
        shareSettings: { editMode: 'all', allowedEditorIds: [], requireApproval: false },
      },
    };
    assert.equal(perms.effectiveCanEditDoc(sharedAll, viewer), true);
    assert.equal(perms.canProposeFileChange(sharedAll, viewer, 'doc'), false);

    const sharedSelected = {
      ...sharedAll,
      presenter: {
        ...sharedAll.presenter,
        shareSettings: { editMode: 'selected', allowedEditorIds: [editor.id], requireApproval: false },
      },
    };
    assert.equal(perms.effectiveCanEditDoc(sharedSelected, editor), true);
    assert.equal(perms.effectiveCanEditDoc(sharedSelected, viewer), false);

    const sharedApproval = {
      ...sharedAll,
      presenter: {
        ...sharedAll.presenter,
        shareSettings: { editMode: 'selected', allowedEditorIds: [editor.id], requireApproval: true },
      },
    };
    assert.equal(perms.effectiveCanEditDoc(sharedApproval, sharer), true);
    assert.equal(perms.effectiveCanEditDoc(sharedApproval, editor), false);
    assert.equal(perms.canProposeFileChange(sharedApproval, editor, 'doc'), true);
    assert.equal(perms.canProposeFileChange(sharedApproval, viewer, 'doc'), false);
    assert.equal(perms.canProposeFileChange(sharedApproval, sharer, 'doc'), false);

    const sharedAutoApproved = {
      ...sharedAll,
      presenter: {
        ...sharedAll.presenter,
        shareSettings: {
          editMode: 'all',
          allowedEditorIds: [],
          requireApproval: true,
          autoApprovedEditorIds: [editor.id],
        },
      },
    };
    assert.equal(perms.effectiveCanEditDoc(sharedAutoApproved, editor), true);
    assert.equal(perms.canProposeFileChange(sharedAutoApproved, editor, 'doc'), false);
    assert.equal(perms.effectiveCanEditDoc(sharedAutoApproved, viewer), false);
    assert.equal(perms.canProposeFileChange(sharedAutoApproved, viewer, 'doc'), true);

    const persistentCtrlRoom = {
      ...baseRoom,
      presenter: {
        presenterId: 'u-other',
        controllerId: sharer.id,
        controllerAuthUserId: sharer.authUserId,
        controllerName: sharer.name,
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 4,
        isSharing: true,
        shareSettings: { editMode: 'all', allowedEditorIds: [], requireApproval: true, autoApprovedEditorIds: [] },
      },
    };
    assert.equal(perms.isFileController(persistentCtrlRoom, sharer, 'doc'), true);
    assert.equal(perms.isFileController(persistentCtrlRoom, { ...sharer, id: 'reconnected-id' }, 'doc'), true);
    assert.equal(perms.isFileController(persistentCtrlRoom, sharer, 'slides'), false);
    assert.equal(perms.isFileController(persistentCtrlRoom, editor, 'doc'), false);

    // Distinct single Controller per file (Word vs Slides)
    const perFileRoom = {
      ...baseRoom,
      presenter: {
        presenterId: sharer.id,
        activeWorkspace: 'doc',
        activeSlideIndex: 0,
        syncVersion: 5,
        isSharing: true,
        fileControllers: {
          doc: {
            controllerId: sharer.id,
            controllerAuthUserId: sharer.authUserId,
            controllerName: sharer.name,
          },
          slides: {
            controllerId: editor.id,
            controllerAuthUserId: editor.authUserId,
            controllerName: editor.name,
          },
        },
        fileShareSettings: {
          doc: { editMode: 'all', allowedEditorIds: [], requireApproval: true, autoApprovedEditorIds: [] },
          slides: { editMode: 'selected', allowedEditorIds: [], requireApproval: true, autoApprovedEditorIds: [] },
        },
      },
    };
    assert.equal(perms.isFileController(perFileRoom, sharer, 'doc'), true);
    assert.equal(perms.isFileController(perFileRoom, sharer, 'slides'), false);
    assert.equal(perms.isFileController(perFileRoom, editor, 'slides'), true);
    assert.equal(perms.isFileController(perFileRoom, editor, 'doc'), false);
    assert.equal(perms.effectiveCanEditDoc(perFileRoom, sharer), true);
    assert.equal(perms.effectiveCanEditDoc(perFileRoom, editor), false);
    assert.equal(perms.canProposeFileChange(perFileRoom, editor, 'doc'), true);

    // Even after Stop showing (isSharing: false), controlled file stays in approval mode with Request Permission
    const stoppedShareRoom = {
      ...perFileRoom,
      presenter: {
        ...perFileRoom.presenter,
        isSharing: false,
      },
    };
    assert.equal(perms.effectiveCanEditDoc(stoppedShareRoom, sharer), true);
    assert.equal(perms.effectiveCanEditDoc(stoppedShareRoom, editor), false);
    assert.equal(perms.canProposeFileChange(stoppedShareRoom, editor, 'doc'), true);
    assert.equal(perms.effectiveCanEditDoc(persistentCtrlRoom, sharer), true);
    assert.equal(perms.effectiveCanEditDoc(persistentCtrlRoom, editor), false);
    assert.equal(perms.canProposeFileChange(persistentCtrlRoom, editor, 'doc'), true);
  });
});
