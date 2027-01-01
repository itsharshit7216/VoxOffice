export type Role = 'HOST' | 'CO_HOST' | 'PRESENTER' | 'EDITOR' | 'VIEWER';

export type WorkspaceTab = 'slides' | 'doc';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  defaultMicDeviceId?: string;
  joinMuted?: boolean;
  pushToTalk?: boolean;
  createdAt: number;
}

export interface RoomPolicies {
  waitingRoomEnabled: boolean;
  isLocked: boolean;
  allowSelfUnmute: boolean;
  docLocked: boolean;
  slidesLocked: boolean;
  lockFreeRoam: boolean;
  priorityAudioDucking: boolean;
  allowParticipantTools?: boolean;
  toolsPermissionOverrides?: Record<string, boolean>;
  bannedUserIds?: string[];
  durationHours?: 1 | 2 | 3 | null;
  scheduledEndAt?: number | null;
}

export interface SharedFileEditSettings {
  editMode: 'all' | 'selected';
  allowedEditorIds: string[];
  requireApproval: boolean;
  autoApprovedEditorIds?: string[];
}

export interface PendingFileChangeMeta {
  id: string;
  fileId?: string;
  workspace: WorkspaceTab;
  authorId: string;
  authorName: string;
  summary: string;
  createdAt: number;
  baseVersion?: number;
  hasConflict?: boolean;
}

export interface CommitHistoryMeta {
  id: string;
  fileId?: string;
  workspace: WorkspaceTab;
  authorName: string;
  summary: string;
  createdAt: number;
}

export interface MeetingFileMeta {
  id: string;
  roomId: string;
  workspace: WorkspaceTab;
  title: string;
  ownerId: string;
  ownerAuthUserId: string;
  ownerName: string;
  controllerId: string | null;
  controllerAuthUserId: string | null;
  controllerName: string | null;
  shareSettings: SharedFileEditSettings;
  createdAt: number;
  updatedAt: number;
}

export interface FileControllerInfo {
  controllerId: string;
  controllerAuthUserId: string;
  controllerName: string;
}

export interface PresenterState {
  presenterId: string;
  activeWorkspace: WorkspaceTab;
  activeSlideIndex: number;
  syncVersion: number;
  isSharing?: boolean;
  controllerId?: string;
  controllerAuthUserId?: string;
  controllerName?: string;
  fileControllers?: Partial<Record<WorkspaceTab, FileControllerInfo>>;
  fileShareSettings?: Partial<Record<WorkspaceTab, SharedFileEditSettings>>;
  activeDocFileId?: string;
  activeSlidesFileId?: string;
  docCommitVersion?: number;
  slidesCommitVersion?: number;
  shareSettings?: SharedFileEditSettings;
}

export interface Participant {
  id: string;
  authUserId: string;
  roomId: string;
  email: string;
  name: string;
  color: string;
  role: Role;
  canSpeak: boolean;
  forceMuted: boolean;
  isMuted: boolean;
  isVideoOn?: boolean;
  isSpeaking: boolean;
  audioLevel: number;
  handRaised: boolean;
  handRaisedAt: number | null;
  canEditDoc: boolean;
  canEditSlide: boolean;
  online: boolean;
  joinedAt: number;
  isGuest?: boolean;
}

export interface WaitingUser {
  id: string;
  authUserId: string;
  email: string;
  name: string;
  requestedAt: number;
  isGuest?: boolean;
}

export interface ChatMessage {
  id: string;
  roomId: string;
  senderId: string;
  senderName: string;
  senderRole: Role;
  content: string;
  isDecision: boolean;
  createdAt: number;
}

export interface AuditEntry {
  id: string;
  roomId: string;
  actorName: string;
  action: string;
  details: string;
  createdAt: number;
}

export interface SlideTableCellStyle {
  bgColor?: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  vAlign?: 'top' | 'middle' | 'bottom';
  fontSize?: number;
}

export interface SlideElement {
  id: string;
  type: 'heading' | 'text' | 'rect' | 'circle' | 'callout' | 'line' | 'image' | 'table';
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  rows?: string[][];
  tableColWidths?: number[];
  tableCellStyles?: SlideTableCellStyle[][];
  fontSize?: number;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  textDecoration?: 'none' | 'underline';
  fontFamily?: string;
  textAlign?: 'left' | 'center' | 'right';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  lineHeight?: number;
  padding?: [number, number, number, number];
  color?: string;
  bgColor?: string;
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number;
  rotation?: number;
  src?: string;
  zIndex: number;
}

export interface SlideData {
  id: string;
  title: string;
  background: string;
  notes: string;
  transition?: 'none' | 'fade' | 'slide' | 'zoom';
  elements: SlideElement[];
}

export interface RoomSnapshot {
  id: string;
  code: string;
  title: string;
  agenda: string;
  hasPasscode: boolean;
  hostId: string;
  hostAuthUserId: string;
  status: 'ACTIVE' | 'ENDED';
  createdAt: number;
  endedAt: number | null;
  policies: RoomPolicies;
  presenter: PresenterState;
  participants: Participant[];
  waitingRoom: WaitingUser[];
  chat: ChatMessage[];
  auditLogs: AuditEntry[];
  pendingFileChanges?: PendingFileChangeMeta[];
  commitHistory?: CommitHistoryMeta[];
  meetingFiles?: MeetingFileMeta[];
}

export interface ActiveRoomListing {
  id: string;
  code: string;
  title: string;
  agenda: string;
  hasPasscode: boolean;
  waitingRoomEnabled: boolean;
  isLocked: boolean;
  hostAuthUserId: string;
  createdAt: number;
  participantCount: number;
}

export interface SystemTelemetry {
  provider?: string;
  projectRef?: string;
  supabaseConnected?: boolean;
  supabaseLatencyMs?: number;
  redisConfigured?: boolean;
  redisConnected?: boolean;
  redisMode?: 'redis' | 'memory-fallback' | 'reconnecting';
  redisLatencyMs?: number | null;
  nodeVersion: string;
  uptimeSec: number;
  activeMemoryRooms: number;
  connectedWebSockets: number;
  usersCount: number;
  activeRoomsCount: number;
  totalRoomsCount: number;
  dbSizeKb?: number;
}

export interface HostPreset {
  id: string;
  authUserId: string;
  name: string;
  initialWorkspace: WorkspaceTab;
  policies: RoomPolicies;
  createdAt: number;
}

export interface WorkspaceFileEntry {
  roomId: string;
  code: string;
  title: string;
  status: 'ACTIVE' | 'ENDED';
  isHost: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface HistoryMeetingFile {
  id: string;
  workspace: WorkspaceTab;
  title: string;
  ownerAuthUserId: string;
  ownerName: string;
  updatedAt: number;
  canDelete: boolean;
}

export interface MeetingHistoryEntry {
  roomId: string;
  code: string;
  title: string;
  agenda: string;
  status: 'ACTIVE' | 'ENDED';
  isHost: boolean;
  createdAt: number;
  endedAt: number | null;
  participantCount: number;
  decisions: ChatMessage[];
  auditLogs: AuditEntry[];
  meetingFiles?: HistoryMeetingFile[];
}

export interface LaserCursor {
  userId: string;
  name: string;
  color: string;
  slideIndex: number;
  x: number;
  y: number;
  active: boolean;
  updatedAt: number;
}

export interface ToastNotice {
  id: string;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export interface MeetingReaction {
  id: string;
  userId: string;
  userName: string;
  emoji: string;
  createdAt: number;
}

export interface CaptionEntry {
  id: string;
  userId: string;
  userName: string;
  text: string;
  sourceLang: string;
  translatedText?: string;
  targetLang?: string;
  createdAt: number;
}

export type StageViewLayout = 'auto' | 'tiled' | 'spotlight' | 'sidebar';

export type StageBackgroundEffect = 'default' | 'aurora' | 'mist' | 'deep';
