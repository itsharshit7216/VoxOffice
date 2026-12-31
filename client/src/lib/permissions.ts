import type { Participant, RoomSnapshot, SharedFileEditSettings, WorkspaceTab } from '@/types';

export const DEFAULT_SHARE_SETTINGS: SharedFileEditSettings = {
  editMode: 'all',
  allowedEditorIds: [],
  requireApproval: true,
  autoApprovedEditorIds: [],
};

export function isFileController(
  room: Pick<RoomSnapshot, 'presenter'>,
  p: Pick<Participant, 'id' | 'authUserId'>
): boolean {
  const { controllerId, controllerAuthUserId, isSharing, presenterId } = room.presenter;
  if (controllerId || controllerAuthUserId) {
    return (
      (Boolean(controllerId) && p.id === controllerId) ||
      (Boolean(controllerAuthUserId) && Boolean(p.authUserId) && p.authUserId === controllerAuthUserId)
    );
  }
  return Boolean(isSharing) && p.id === presenterId;
}

function isAutoApprovedEditor(
  settings: SharedFileEditSettings,
  p: Pick<Participant, 'id' | 'authUserId'>
): boolean {
  const list = settings.autoApprovedEditorIds;
  if (!list || list.length === 0) return false;
  return list.includes(p.id) || (Boolean(p.authUserId) && list.includes(p.authUserId));
}

export function isHostOrCoHost(role: Participant['role']): boolean {
  return role === 'HOST' || role === 'CO_HOST';
}

export function effectiveCanUseTools(
  room: Pick<RoomSnapshot, 'status' | 'policies'>,
  p: Pick<Participant, 'id' | 'authUserId' | 'role'>
): boolean {
  if (room.status === 'ENDED') return false;
  if (isHostOrCoHost(p.role)) return true;
  const overrides = room.policies.toolsPermissionOverrides;
  if (overrides) {
    if (p.authUserId && typeof overrides[p.authUserId] === 'boolean') {
      return overrides[p.authUserId];
    }
    if (typeof overrides[p.id] === 'boolean') {
      return overrides[p.id];
    }
  }
  return room.policies.allowParticipantTools !== false;
}

function getActiveShareSettings(
  room: Pick<RoomSnapshot, 'presenter'>,
  workspace: WorkspaceTab
): SharedFileEditSettings | null {
  if (!room.presenter.isSharing || room.presenter.activeWorkspace !== workspace) {
    return null;
  }
  return room.presenter.shareSettings ?? DEFAULT_SHARE_SETTINGS;
}

export function isAllowedSharedFileEditor(
  room: Pick<RoomSnapshot, 'status' | 'policies' | 'presenter'>,
  p: Pick<Participant, 'id' | 'authUserId' | 'role'>,
  workspace: WorkspaceTab
): boolean {
  if (room.status === 'ENDED') return false;
  if (isFileController(room, p)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (workspace === 'doc' && room.policies.docLocked && !isHostOrCoHost(p.role)) return false;
  if (workspace === 'slides' && room.policies.slidesLocked && !isHostOrCoHost(p.role) && p.role !== 'PRESENTER') {
    return false;
  }
  const settings = getActiveShareSettings(room, workspace);
  if (!settings) return false;
  if (settings.editMode === 'all') return true;
  return (
    settings.allowedEditorIds.includes(p.id) ||
    (Boolean(p.authUserId) && settings.allowedEditorIds.includes(p.authUserId))
  );
}

export function canProposeFileChange(
  room: Pick<RoomSnapshot, 'status' | 'policies' | 'presenter'>,
  p: Pick<Participant, 'id' | 'authUserId' | 'role'>,
  workspace: WorkspaceTab
): boolean {
  const settings = getActiveShareSettings(room, workspace);
  if (!settings || !settings.requireApproval) return false;
  if (isFileController(room, p)) return false;
  if (isAutoApprovedEditor(settings, p)) return false;
  return isAllowedSharedFileEditor(room, p, workspace);
}

export function effectiveCanEditDoc(room: RoomSnapshot, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (isFileController(room, p)) return true;
  const settings = getActiveShareSettings(room, 'doc');
  if (settings) {
    if (!isAllowedSharedFileEditor(room, p, 'doc')) return false;
    return !settings.requireApproval || isAutoApprovedEditor(settings, p);
  }
  if (isHostOrCoHost(p.role)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (room.policies.docLocked) return false;
  return p.canEditDoc;
}

export function effectiveCanEditSlides(room: RoomSnapshot, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (isFileController(room, p)) return true;
  const settings = getActiveShareSettings(room, 'slides');
  if (settings) {
    if (!isAllowedSharedFileEditor(room, p, 'slides')) return false;
    return !settings.requireApproval || isAutoApprovedEditor(settings, p);
  }
  if (isHostOrCoHost(p.role)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (p.role === 'PRESENTER') return p.canEditSlide;
  if (room.policies.slidesLocked) return false;
  return p.canEditSlide;
}

export function effectiveCanSpeak(room: RoomSnapshot, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (p.forceMuted) return false;
  if (isHostOrCoHost(p.role) || p.role === 'PRESENTER') return true;
  if (room.policies.allowSelfUnmute) return true;
  return p.canSpeak;
}
