import type { Participant, RoomSnapshot } from '@/types';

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

export function effectiveCanEditDoc(room: RoomSnapshot, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
  if (isHostOrCoHost(p.role)) return true;
  if (!effectiveCanUseTools(room, p)) return false;
  if (room.policies.docLocked) return false;
  return p.canEditDoc;
}

export function effectiveCanEditSlides(room: RoomSnapshot, p: Participant): boolean {
  if (room.status === 'ENDED') return false;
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
