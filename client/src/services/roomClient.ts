import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { mintWsTicket } from './api';
import { supabase } from './supabase';
import type {
  CaptionEntry,
  ChatMessage,
  LaserCursor,
  MeetingReaction,
  PendingFileChangeMeta,
  PresenterState,
  Role,
  RoomPolicies,
  RoomSnapshot,
  SharedFileEditSettings,
  SlideData,
  SlideElement,
  ToastNotice,
  WorkspaceTab,
} from '@/types';

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export const CH_DOC_SYNC = 0x00;
export const CH_DOC_AWARENESS = 0x01;
export const CH_SLIDES_SYNC = 0x02;
export const CH_SLIDES_AWARENESS = 0x03;

const MAX_PENDING_JSON_QUEUE = 50;
const DURABLE_JSON_TYPES = new Set([
  'CHAT_SEND',
  'CHAT_TOGGLE_DECISION',
  'PROPOSE_FILE_CHANGE',
  'REVIEW_FILE_CHANGE',
  'UNDO_LAST_COMMIT',
  'CREATE_MEETING_FILE',
  'OPEN_MEETING_FILE',
  'RENAME_MEETING_FILE',
  'DELETE_MEETING_FILE',
  'UPDATE_SHARE_SETTINGS',
  'SHARE_FILE_VIEW',
  'HOST_ACTION',
  'RAISE_HAND',
  'REPORT_ABUSE',
]);

export interface RoomClientEvents {
  onSnapshot?: (snapshot: RoomSnapshot, selfId: string) => void;
  onVoiceUpdate?: (payload: {
    userId: string;
    isMuted: boolean;
    isSpeaking: boolean;
    audioLevel: number;
  }) => void;
  onCameraUpdate?: (payload: { userId: string; isVideoOn: boolean }) => void;
  onPeerJoined?: (userId: string) => void;
  onPeerLeft?: (userId: string) => void;
  onWebRtcSignal?: (fromUserId: string, signal: unknown) => void;
  onLaserPointer?: (cursor: LaserCursor) => void;
  onChatMessage?: (message: ChatMessage) => void;
  onChatUpdated?: (messageId: string, isDecision: boolean) => void;
  onForceFollowSync?: (presenter: PresenterState, sharedBy?: string) => void;
  onFileShareStopped?: (presenter: PresenterState, stoppedById: string, stoppedBy?: string) => void;
  onPermissionRequested?: (request: PendingFileChangeMeta) => void;
  onFileChangeResolved?: (payload: {
    workspace: WorkspaceTab;
    decision: 'approve' | 'reject';
    summary: string;
  }) => void;
  onActiveFileOpened?: (payload: {
    workspace: WorkspaceTab;
    fileId: string;
    title: string;
  }) => void;
  onHostNotice?: (notice: ToastNotice) => void;
  onReaction?: (reaction: MeetingReaction) => void;
  onCaptionLine?: (caption: CaptionEntry) => void;
  onScreenShareState?: (payload: {
    userId: string;
    userName: string;
    active: boolean;
  }) => void;
  onKicked?: (reason: string) => void;
  onForceMuted?: (payload: { targetUserId?: string; reason?: string }) => void;
  onMeetingEnded?: (endedAt: number) => void;
  onConnectionStatus?: (status: 'connecting' | 'connected' | 'reconnecting' | 'closed') => void;
}

export class RoomRealtimeClient {
  public readonly docYdoc = new Y.Doc();
  public readonly slidesYdoc = new Y.Doc();
  public readonly docAwareness = new awarenessProtocol.Awareness(this.docYdoc);
  public readonly slidesAwareness = new awarenessProtocol.Awareness(this.slidesYdoc);
  public readonly docProvider = { awareness: this.docAwareness };

  private ws: WebSocket | null = null;
  private token: string;
  private events: RoomClientEvents;
  private closedManually = false;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private reconnectAttempt = 0;
  private lastAwarenessUserKey = '';
  private authUnsubscribe: (() => void) | null = null;
  private isGuest = false;
  private pendingJsonQueue: Array<Record<string, unknown>> = [];
  private queuedNoticeSent = false;
  private hasUnsyncedDoc = false;
  private hasUnsyncedSlides = false;

  constructor(token: string, events: RoomClientEvents, options?: { isGuest?: boolean }) {
    this.token = token;
    this.events = events;
    this.isGuest = Boolean(options?.isGuest);

    this.docYdoc.on('update', this.handleLocalDocUpdate);
    this.slidesYdoc.on('update', this.handleLocalSlidesUpdate);
    this.docAwareness.on('update', this.handleLocalDocAwareness);
    this.slidesAwareness.on('update', this.handleLocalSlidesAwareness);

    if (!this.isGuest) {
      const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'TOKEN_REFRESHED' && session?.access_token) {
          this.sendJson({ type: 'REFRESH_SUPABASE_TOKEN', accessToken: session.access_token });
        }
      });
      this.authUnsubscribe = () => authSub.subscription.unsubscribe();
    }

    this.connect();
  }

  public reconnectNow(): void {
    if (this.closedManually) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempt = 0;
    if (this.ws && this.ws.readyState !== WebSocket.OPEN) {
      try {
        this.ws.close();
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
    if (!this.ws) {
      this.connect();
    }
  }

  public updateEvents(events: RoomClientEvents): void {
    this.events = events;
  }

  public setLocalUserAwareness(user: { userId: string; name: string; color: string }): void {
    const key = `${user.userId}|${user.name}|${user.color}`;
    if (key === this.lastAwarenessUserKey) return;
    this.lastAwarenessUserKey = key;
    this.docAwareness.setLocalStateField('user', user);
    this.slidesAwareness.setLocalStateField('user', user);
  }

  public setSelectedSlideElementAwareness(slideId: string | null, elementId: string | null): void {
    this.slidesAwareness.setLocalStateField('selection', { slideId, elementId });
  }

  private connect(): void {
    if (this.closedManually) return;
    this.events.onConnectionStatus?.('connecting');

    void mintWsTicket(this.token, this.isGuest)
      .then((ticket) => {
        if (this.closedManually) return;
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${proto}//${window.location.host}/ws?ticket=${encodeURIComponent(ticket)}`;
        const ws = new WebSocket(url);
        ws.binaryType = 'arraybuffer';
        this.ws = ws;

        ws.onopen = () => {
          if (this.ws !== ws) return;
          this.reconnectAttempt = 0;
          this.events.onConnectionStatus?.('connected');
          this.startKeepAlivePing();
          this.sendSyncStep1(CH_DOC_SYNC, this.docYdoc);
          this.sendSyncStep1(CH_SLIDES_SYNC, this.slidesYdoc);

          const docAw = awarenessProtocol.encodeAwarenessUpdate(this.docAwareness, [
            this.docYdoc.clientID,
          ]);
          this.sendBinary(CH_DOC_AWARENESS, docAw, true);

          const slAw = awarenessProtocol.encodeAwarenessUpdate(this.slidesAwareness, [
            this.slidesYdoc.clientID,
          ]);
          this.sendBinary(CH_SLIDES_AWARENESS, slAw, true);
        };

        ws.onmessage = (evt) => {
          if (this.ws !== ws) return;
          if (evt.data instanceof ArrayBuffer) {
            this.handleBinaryMessage(new Uint8Array(evt.data));
            return;
          }
          if (typeof evt.data === 'string') {
            try {
              const msg = JSON.parse(evt.data) as Record<string, unknown>;
              this.handleJsonMessage(msg);
            } catch {
              // ignore
            }
          }
        };

        ws.onclose = (evt) => {
          if (this.ws !== ws) return;
          this.stopKeepAlivePing();
          if (this.closedManually) {
            this.events.onConnectionStatus?.('closed');
            return;
          }
          // Do not fight superseded/removed/ended sessions — prevents 1.5s ping-pong reconnect loops.
          if (evt.code === 4000 || evt.code === 4003 || evt.code === 4010) {
            this.closedManually = true;
            this.events.onConnectionStatus?.('closed');
            if (evt.code === 4000) {
              this.events.onHostNotice?.({
                id: `${Date.now()}-${Math.random()}`,
                level: 'info',
                message: 'Connected from another window or refreshed session.',
              });
            }
            return;
          }
          this.events.onConnectionStatus?.('reconnecting');
          const delayMs = Math.min(10_000, 1500 * Math.pow(2, this.reconnectAttempt));
          this.reconnectAttempt += 1;
          this.reconnectTimer = window.setTimeout(() => {
            this.connect();
          }, delayMs);
        };
      })
      .catch(() => {
        if (this.closedManually) return;
        this.events.onConnectionStatus?.('reconnecting');
        const delayMs = Math.min(10_000, 2000 * Math.pow(2, this.reconnectAttempt));
        this.reconnectAttempt += 1;
        this.reconnectTimer = window.setTimeout(() => {
          this.connect();
        }, delayMs);
      });
  }

  private sendSyncStep1(channel: number, doc: Y.Doc): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, channel);
    syncProtocol.writeSyncStep1(enc, doc);
    this.ws.send(encoding.toUint8Array(enc));
  }

  private sendBinary(channel: number, payload: Uint8Array, wrapVarUint8Array = false): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, channel);
    if (wrapVarUint8Array) encoding.writeVarUint8Array(enc, payload);
    else encoding.writeUint8Array(enc, payload);
    this.ws.send(encoding.toUint8Array(enc));
  }

  private handleLocalDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === 'remote') return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.hasUnsyncedDoc = true;
      return;
    }
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, CH_DOC_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.ws.send(encoding.toUint8Array(enc));
  };

  private handleLocalSlidesUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === 'remote') return;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.hasUnsyncedSlides = true;
      return;
    }
    const enc = encoding.createEncoder();
    encoding.writeUint8(enc, CH_SLIDES_SYNC);
    syncProtocol.writeUpdate(enc, update);
    this.ws.send(encoding.toUint8Array(enc));
  };

  private handleLocalDocAwareness = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ): void => {
    if (origin === 'remote') return;
    const changed = added.concat(updated, removed);
    const update = awarenessProtocol.encodeAwarenessUpdate(this.docAwareness, changed);
    this.sendBinary(CH_DOC_AWARENESS, update, true);
  };

  private handleLocalSlidesAwareness = (
    { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown
  ): void => {
    if (origin === 'remote') return;
    const changed = added.concat(updated, removed);
    const update = awarenessProtocol.encodeAwarenessUpdate(this.slidesAwareness, changed);
    this.sendBinary(CH_SLIDES_AWARENESS, update, true);
  };

  private handleBinaryMessage(buf: Uint8Array): void {
    if (buf.byteLength < 2) return;
    const channel = buf[0];
    const payload = buf.subarray(1);

    if (channel === CH_DOC_SYNC) {
      const decoder = decoding.createDecoder(payload);
      const encoder = encoding.createEncoder();
      encoding.writeUint8(encoder, CH_DOC_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, this.docYdoc, 'remote');
      if (encoding.length(encoder) > 1 && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(encoding.toUint8Array(encoder));
      }
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.hasUnsyncedDoc = false;
      }
      return;
    }

    if (channel === CH_SLIDES_SYNC) {
      const decoder = decoding.createDecoder(payload);
      const encoder = encoding.createEncoder();
      encoding.writeUint8(encoder, CH_SLIDES_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, this.slidesYdoc, 'remote');
      if (encoding.length(encoder) > 1 && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(encoding.toUint8Array(encoder));
      }
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.hasUnsyncedSlides = false;
      }
      return;
    }

    if (channel === CH_DOC_AWARENESS) {
      const decoder = decoding.createDecoder(payload);
      awarenessProtocol.applyAwarenessUpdate(
        this.docAwareness,
        decoding.readVarUint8Array(decoder),
        'remote'
      );
      return;
    }

    if (channel === CH_SLIDES_AWARENESS) {
      const decoder = decoding.createDecoder(payload);
      awarenessProtocol.applyAwarenessUpdate(
        this.slidesAwareness,
        decoding.readVarUint8Array(decoder),
        'remote'
      );
    }
  }

  private handleJsonMessage(msg: Record<string, unknown>): void {
    const type = String(msg.type ?? '');
    if (type === 'ROOM_SNAPSHOT') {
      this.flushPendingJsonQueue();
      this.events.onSnapshot?.(msg.snapshot as RoomSnapshot, String(msg.selfId));
    } else if (type === 'PARTICIPANT_VOICE') {
      this.events.onVoiceUpdate?.({
        userId: String(msg.userId),
        isMuted: Boolean(msg.isMuted),
        isSpeaking: Boolean(msg.isSpeaking),
        audioLevel: Number(msg.audioLevel ?? 0),
      });
    } else if (type === 'PARTICIPANT_CAMERA') {
      this.events.onCameraUpdate?.({
        userId: String(msg.userId),
        isVideoOn: Boolean(msg.isVideoOn),
      });
    } else if (type === 'PEER_JOINED') {
      this.events.onPeerJoined?.(String(msg.userId));
    } else if (type === 'PEER_LEFT') {
      this.events.onPeerLeft?.(String(msg.userId));
    } else if (type === 'WEBRTC_SIGNAL') {
      this.events.onWebRtcSignal?.(String(msg.fromUserId), msg.signal);
    } else if (type === 'LASER_POINTER') {
      this.events.onLaserPointer?.({
        userId: String(msg.userId),
        name: String(msg.name),
        color: String(msg.color),
        slideIndex: Number(msg.slideIndex ?? 0),
        x: Number(msg.x ?? 0),
        y: Number(msg.y ?? 0),
        active: Boolean(msg.active),
        updatedAt: Date.now(),
      });
    } else if (type === 'CHAT_MESSAGE') {
      this.events.onChatMessage?.(msg.message as ChatMessage);
    } else if (type === 'CHAT_UPDATED') {
      this.events.onChatUpdated?.(String(msg.messageId), Boolean(msg.isDecision));
    } else if (type === 'FORCE_FOLLOW_SYNC') {
      this.events.onForceFollowSync?.(
        msg.presenter as PresenterState,
        typeof msg.sharedBy === 'string' ? msg.sharedBy : undefined
      );
    } else if (type === 'FILE_SHARE_STOPPED') {
      this.events.onFileShareStopped?.(
        msg.presenter as PresenterState,
        String(msg.stoppedById ?? ''),
        typeof msg.stoppedBy === 'string' ? msg.stoppedBy : undefined
      );
    } else if (type === 'PERMISSION_REQUESTED' && msg.request) {
      this.events.onPermissionRequested?.(msg.request as PendingFileChangeMeta);
    } else if (type === 'FILE_CHANGE_RESOLVED') {
      this.events.onFileChangeResolved?.({
        workspace: msg.workspace === 'doc' ? 'doc' : 'slides',
        decision: msg.decision === 'approve' ? 'approve' : 'reject',
        summary: String(msg.summary ?? ''),
      });
    } else if (type === 'ACTIVE_FILE_OPENED') {
      this.events.onActiveFileOpened?.({
        workspace: msg.workspace === 'doc' ? 'doc' : 'slides',
        fileId: String(msg.fileId ?? ''),
        title: String(msg.title ?? ''),
      });
    } else if (type === 'HOST_NOTICE') {
      this.events.onHostNotice?.({
        id: `${Date.now()}-${Math.random()}`,
        level: (msg.level as ToastNotice['level']) || 'info',
        message: String(msg.message ?? ''),
      });
    } else if (type === 'REACTION' && msg.reaction) {
      this.events.onReaction?.(msg.reaction as MeetingReaction);
    } else if (type === 'CAPTION_LINE' && msg.caption) {
      this.events.onCaptionLine?.(msg.caption as CaptionEntry);
    } else if (type === 'SCREEN_SHARE_STATE') {
      this.events.onScreenShareState?.({
        userId: String(msg.userId ?? ''),
        userName: String(msg.userName ?? 'Participant'),
        active: Boolean(msg.active),
      });
    } else if (type === 'FORCE_MUTED') {
      this.events.onForceMuted?.({
        targetUserId: typeof msg.targetUserId === 'string' ? msg.targetUserId : undefined,
        reason: typeof msg.reason === 'string' ? msg.reason : undefined,
      });
    } else if (type === 'KICKED') {
      this.closedManually = true;
      this.clearPendingState();
      this.events.onKicked?.(String(msg.reason ?? 'Removed by host'));
    } else if (type === 'MEETING_ENDED') {
      this.clearPendingState();
      this.events.onMeetingEnded?.(Number(msg.endedAt ?? Date.now()));
    }
  }

  private flushPendingJsonQueue(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const flushedCount = this.pendingJsonQueue.length;
    while (this.pendingJsonQueue.length > 0) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) break;
      const next = this.pendingJsonQueue.shift()!;
      this.ws.send(JSON.stringify(next));
    }
    if (this.pendingJsonQueue.length === 0) {
      this.queuedNoticeSent = false;
      if (flushedCount > 0) {
        this.events.onHostNotice?.({
          id: `${Date.now()}-${Math.random()}`,
          level: 'info',
          message:
            flushedCount === 1
              ? 'Reconnected — sent your queued action.'
              : `Reconnected — sent ${flushedCount} queued actions.`,
        });
      }
    }
  }

  private clearPendingState(): void {
    this.pendingJsonQueue = [];
    this.queuedNoticeSent = false;
    this.hasUnsyncedDoc = false;
    this.hasUnsyncedSlides = false;
  }

  public hasUnsyncedWork(): boolean {
    return (
      this.hasUnsyncedDoc ||
      this.hasUnsyncedSlides ||
      this.pendingJsonQueue.length > 0
    );
  }

  public getPendingQueueLength(): number {
    return this.pendingJsonQueue.length;
  }

  public sendJson(payload: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return;
    }
    const type = String(payload.type ?? '');
    if (!this.closedManually && DURABLE_JSON_TYPES.has(type)) {
      if (this.pendingJsonQueue.length >= MAX_PENDING_JSON_QUEUE) {
        this.pendingJsonQueue.shift();
      }
      this.pendingJsonQueue.push(payload);
      if (!this.queuedNoticeSent) {
        this.queuedNoticeSent = true;
        this.events.onHostNotice?.({
          id: `${Date.now()}-${Math.random()}`,
          level: 'info',
          message: 'Reconnecting — your action is queued and will sync automatically.',
        });
      }
    }
  }

  private startKeepAlivePing(): void {
    this.stopKeepAlivePing();
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'PING' }));
      }
    }, 20_000);
  }

  private stopKeepAlivePing(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  public sendVoiceState(isMuted: boolean, isSpeaking: boolean, audioLevel: number): void {
    this.sendJson({ type: 'VOICE_STATE', isMuted, isSpeaking, audioLevel });
  }

  public sendCameraState(isVideoOn: boolean): void {
    this.sendJson({ type: 'CAMERA_STATE', isVideoOn });
  }

  public sendRaiseHand(raised: boolean): void {
    this.sendJson({ type: 'RAISE_HAND', raised });
  }

  public sendSyncParticipants(): void {
    this.sendJson({ type: 'SYNC_PARTICIPANTS' });
  }

  public sendLeaveMeeting(): void {
    this.sendJson({ type: 'LEAVE_MEETING' });
  }

  public applyRemoteDocUpdate(updateBytes: Uint8Array): void {
    if (updateBytes.byteLength === 0) return;
    Y.applyUpdate(this.docYdoc, updateBytes, 'remote');
  }

  public applyRemoteSlidesUpdate(updateBytes: Uint8Array): void {
    if (updateBytes.byteLength === 0) return;
    Y.applyUpdate(this.slidesYdoc, updateBytes, 'remote');
  }

  public sendWebRtcSignal(targetUserId: string, signal: unknown): void {
    this.sendJson({ type: 'WEBRTC_SIGNAL', targetUserId, signal });
  }

  public sendPresenterNav(activeWorkspace: 'slides' | 'doc', activeSlideIndex: number): void {
    this.sendJson({ type: 'PRESENTER_NAV', activeWorkspace, activeSlideIndex });
  }

  public sendShareFileView(
    activeWorkspace: 'slides' | 'doc',
    activeSlideIndex = 0,
    shareSettings?: SharedFileEditSettings
  ): void {
    this.sendJson({
      type: 'SHARE_FILE_VIEW',
      active: true,
      activeWorkspace,
      activeSlideIndex,
      ...(shareSettings ? { shareSettings } : {}),
    });
  }

  public sendStopFileView(activeWorkspace?: WorkspaceTab): void {
    this.sendJson({
      type: 'SHARE_FILE_VIEW',
      active: false,
      ...(activeWorkspace ? { activeWorkspace } : {}),
    });
  }

  public sendUpdateShareSettings(
    shareSettings: SharedFileEditSettings,
    workspace?: WorkspaceTab
  ): void {
    this.sendJson({
      type: 'UPDATE_SHARE_SETTINGS',
      shareSettings,
      ...(workspace ? { workspace } : {}),
    });
  }

  public sendProposeFileChange(
    workspace: WorkspaceTab,
    summary: string,
    updateBytes: Uint8Array,
    baseVersion = 0
  ): void {
    this.sendJson({
      type: 'PROPOSE_FILE_CHANGE',
      workspace,
      summary,
      baseVersion,
      updateBase64: bytesToBase64(updateBytes),
    });
  }

  public sendReviewFileChange(
    changeId: string,
    decision: 'approve' | 'reject',
    options: boolean | { alwaysAllow?: boolean; alwaysAsk?: boolean } = false
  ): void {
    const opts = typeof options === 'boolean' ? { alwaysAllow: options } : options;
    this.sendJson({
      type: 'REVIEW_FILE_CHANGE',
      changeId,
      decision,
      alwaysAllow: Boolean(opts.alwaysAllow),
      alwaysAsk: Boolean(opts.alwaysAsk),
    });
  }

  public sendUndoLastCommit(workspace: WorkspaceTab): void {
    this.sendJson({ type: 'UNDO_LAST_COMMIT', workspace });
  }

  public createMeetingFile(workspace: WorkspaceTab, title?: string): void {
    this.sendJson({
      type: 'CREATE_MEETING_FILE',
      workspace,
      ...(title ? { title } : {}),
    });
  }

  public openMeetingFile(fileId: string): void {
    this.sendJson({ type: 'OPEN_MEETING_FILE', fileId });
  }

  public renameMeetingFile(fileId: string, title: string): void {
    this.sendJson({ type: 'RENAME_MEETING_FILE', fileId, title });
  }

  public deleteMeetingFile(fileId: string): void {
    this.sendJson({ type: 'DELETE_MEETING_FILE', fileId });
  }

  public sendLaserPointer(slideIndex: number, x: number, y: number, active: boolean): void {
    this.sendJson({ type: 'LASER_POINTER', slideIndex, x, y, active });
  }

  public sendChat(content: string, isDecision = false): void {
    this.sendJson({ type: 'CHAT_SEND', content, isDecision });
  }

  public toggleChatDecision(messageId: string, isDecision: boolean): void {
    this.sendJson({ type: 'CHAT_TOGGLE_DECISION', messageId, isDecision });
  }

  public sendReaction(emoji: string): void {
    this.sendJson({ type: 'REACTION', emoji });
  }

  public sendCaptionLine(text: string, sourceLang: string): void {
    this.sendJson({ type: 'CAPTION_LINE', text, sourceLang });
  }

  public sendScreenShareState(active: boolean): void {
    this.sendJson({ type: 'SCREEN_SHARE_STATE', active });
  }

  public sendReportAbuse(targetName: string, reason: string): void {
    this.sendJson({ type: 'REPORT_ABUSE', targetName, reason });
  }

  public sendHostAction(action: string, params: Record<string, unknown> = {}): void {
    this.sendJson({ type: 'HOST_ACTION', action, ...params });
  }

  public updatePolicies(policies: Partial<RoomPolicies>): void {
    this.sendHostAction('UPDATE_POLICIES', { policies });
  }

  public setParticipantRole(targetUserId: string, role: Role): void {
    this.sendHostAction('PARTICIPANT_ROLE', { targetUserId, role });
  }

  public destroy(): void {
    this.closedManually = true;
    this.clearPendingState();
    this.stopKeepAlivePing();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.authUnsubscribe?.();
    this.authUnsubscribe = null;
    this.docYdoc.off('update', this.handleLocalDocUpdate);
    this.slidesYdoc.off('update', this.handleLocalSlidesUpdate);
    this.docAwareness.off('update', this.handleLocalDocAwareness);
    this.slidesAwareness.off('update', this.handleLocalSlidesAwareness);
    this.docAwareness.destroy();
    this.slidesAwareness.destroy();
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.docYdoc.destroy();
    this.slidesYdoc.destroy();
  }
}

export function readSlidesFromYDoc(slidesYdoc: Y.Doc): SlideData[] {
  const slideOrder = slidesYdoc.getArray<string>('slideOrder');
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');
  const result: SlideData[] = [];

  for (const slideId of slideOrder.toArray()) {
    const sMap = slidesMap.get(slideId);
    if (!sMap) continue;
    const elOrder = sMap.get('elementOrder') as Y.Array<string> | undefined;
    const elMap = sMap.get('elementsMap') as Y.Map<Y.Map<unknown>> | undefined;
    const elements: SlideElement[] = [];

    if (elOrder && elMap) {
      for (const elId of elOrder.toArray()) {
        const item = elMap.get(elId);
        if (!item) continue;
        let rows: string[][] | undefined;
        const rowsJson = item.get('rowsJson');
        if (typeof rowsJson === 'string') {
          try {
            rows = JSON.parse(rowsJson) as string[][];
          } catch {
            rows = undefined;
          }
        }
        let tableColWidths: number[] | undefined;
        const colWidthsJson = item.get('tableColWidthsJson');
        if (typeof colWidthsJson === 'string') {
          try {
            tableColWidths = JSON.parse(colWidthsJson) as number[];
          } catch {
            tableColWidths = undefined;
          }
        }
        let tableCellStyles: SlideElement['tableCellStyles'];
        const cellStylesJson = item.get('tableCellStylesJson');
        if (typeof cellStylesJson === 'string') {
          try {
            tableCellStyles = JSON.parse(cellStylesJson) as SlideElement['tableCellStyles'];
          } catch {
            tableCellStyles = undefined;
          }
        }
        let padding: SlideElement['padding'];
        const paddingJson = item.get('paddingJson');
        if (typeof paddingJson === 'string') {
          try {
            const parsedPad = JSON.parse(paddingJson) as unknown;
            if (Array.isArray(parsedPad) && parsedPad.length === 4) {
              padding = parsedPad.map((v) => Number(v) || 0) as [number, number, number, number];
            }
          } catch {
            padding = undefined;
          }
        }
        elements.push({
          id: String(item.get('id') ?? elId),
          type: (item.get('type') as SlideElement['type']) ?? 'text',
          x: Number(item.get('x') ?? 80),
          y: Number(item.get('y') ?? 80),
          w: Number(item.get('w') ?? 320),
          h: Number(item.get('h') ?? 100),
          zIndex: Number(item.get('zIndex') ?? 1),
          text: item.get('text') !== undefined ? String(item.get('text')) : undefined,
          rows,
          tableColWidths,
          tableCellStyles,
          fontSize: item.get('fontSize') !== undefined ? Number(item.get('fontSize')) : undefined,
          fontWeight: (item.get('fontWeight') as 'normal' | 'bold' | undefined) ?? undefined,
          fontStyle: (item.get('fontStyle') as 'normal' | 'italic' | undefined) ?? undefined,
          textDecoration:
            (item.get('textDecoration') as 'none' | 'underline' | undefined) ?? undefined,
          fontFamily:
            item.get('fontFamily') !== undefined ? String(item.get('fontFamily')) : undefined,
          textAlign: (item.get('textAlign') as 'left' | 'center' | 'right' | undefined) ?? undefined,
          verticalAlign:
            (item.get('verticalAlign') as 'top' | 'middle' | 'bottom' | undefined) ?? undefined,
          lineHeight:
            item.get('lineHeight') !== undefined ? Number(item.get('lineHeight')) : undefined,
          padding,
          color: item.get('color') !== undefined ? String(item.get('color')) : undefined,
          bgColor: item.get('bgColor') !== undefined ? String(item.get('bgColor')) : undefined,
          borderColor:
            item.get('borderColor') !== undefined ? String(item.get('borderColor')) : undefined,
          borderWidth:
            item.get('borderWidth') !== undefined ? Number(item.get('borderWidth')) : undefined,
          borderRadius:
            item.get('borderRadius') !== undefined ? Number(item.get('borderRadius')) : undefined,
          rotation: item.get('rotation') !== undefined ? Number(item.get('rotation')) : undefined,
          src: item.get('src') !== undefined ? String(item.get('src')) : undefined,
        });
      }
    }

    elements.sort((a, b) => a.zIndex - b.zIndex);
    result.push({
      id: String(sMap.get('id') ?? slideId),
      title: String(sMap.get('title') ?? 'Slide'),
      background: String(sMap.get('background') ?? '#ffffff'),
      notes: String(sMap.get('notes') ?? ''),
      transition: (sMap.get('transition') as SlideData['transition']) ?? 'none',
      elements,
    });
  }
  return result;
}

export function createSlideInYDoc(slidesYdoc: Y.Doc, title?: string): string {
  const slideId = `slide-${Math.random().toString(36).slice(2, 10)}`;
  const elId1 = `el-${Math.random().toString(36).slice(2, 10)}`;
  const slideOrder = slidesYdoc.getArray<string>('slideOrder');
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');

  slidesYdoc.transact(() => {
    const sMap = new Y.Map<unknown>();
    sMap.set('id', slideId);
    sMap.set('title', title || `Slide ${slideOrder.length + 1}`);
    sMap.set('background', '#ffffff');
    sMap.set('notes', '');

    const elOrder = new Y.Array<string>();
    const elMap = new Y.Map<Y.Map<unknown>>();

    const heading = new Y.Map<unknown>();
    heading.set('id', elId1);
    heading.set('type', 'heading');
    heading.set('x', 80);
    heading.set('y', 64);
    heading.set('w', 1000);
    heading.set('h', 72);
    heading.set('zIndex', 1);
    heading.set('text', title || `Slide ${slideOrder.length + 1}`);
    heading.set('fontSize', 36);
    heading.set('fontWeight', 'bold');
    heading.set('color', '#09090b');
    heading.set('textAlign', 'left');

    elOrder.push([elId1]);
    elMap.set(elId1, heading);
    sMap.set('elementOrder', elOrder);
    sMap.set('elementsMap', elMap);
    slidesMap.set(slideId, sMap);
    slideOrder.push([slideId]);
  });

  return slideId;
}

export function deleteSlideInYDoc(slidesYdoc: Y.Doc, slideId: string): void {
  const slideOrder = slidesYdoc.getArray<string>('slideOrder');
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');
  if (slideOrder.length <= 1) return;

  slidesYdoc.transact(() => {
    const idx = slideOrder.toArray().indexOf(slideId);
    if (idx !== -1) slideOrder.delete(idx, 1);
    slidesMap.delete(slideId);
  });
}

export function updateSlideMetaInYDoc(
  slidesYdoc: Y.Doc,
  slideId: string,
  patch: Partial<Pick<SlideData, 'title' | 'background' | 'notes' | 'transition'>>
): void {
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');
  const sMap = slidesMap.get(slideId);
  if (!sMap) return;
  slidesYdoc.transact(() => {
    if (patch.title !== undefined) sMap.set('title', patch.title);
    if (patch.background !== undefined) sMap.set('background', patch.background);
    if (patch.notes !== undefined) sMap.set('notes', patch.notes);
    if (patch.transition !== undefined) sMap.set('transition', patch.transition);
  });
}

export function reorderSlideInYDoc(
  slidesYdoc: Y.Doc,
  fromIndex: number,
  toIndex: number
): void {
  const slideOrder = slidesYdoc.getArray<string>('slideOrder');
  const arr = slideOrder.toArray();
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= arr.length ||
    toIndex >= arr.length ||
    fromIndex === toIndex
  ) {
    return;
  }
  const slideId = arr[fromIndex];
  slidesYdoc.transact(() => {
    slideOrder.delete(fromIndex, 1);
    slideOrder.insert(toIndex, [slideId]);
  });
}

export function duplicateSlideInYDoc(slidesYdoc: Y.Doc, slideId: string): string | null {
  const slides = readSlidesFromYDoc(slidesYdoc);
  const idx = slides.findIndex((s) => s.id === slideId);
  if (idx === -1) return null;
  const src = slides[idx];
  const newSlideId = `slide-${Math.random().toString(36).slice(2, 10)}`;
  const slideOrder = slidesYdoc.getArray<string>('slideOrder');
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');

  slidesYdoc.transact(() => {
    const sMap = new Y.Map<unknown>();
    sMap.set('id', newSlideId);
    sMap.set('title', `${src.title} (Copy)`);
    sMap.set('background', src.background);
    sMap.set('notes', src.notes);
    if (src.transition) sMap.set('transition', src.transition);

    const elOrder = new Y.Array<string>();
    const elMap = new Y.Map<Y.Map<unknown>>();
    for (const el of src.elements) {
      const newElId = `el-${Math.random().toString(36).slice(2, 10)}`;
      const item = new Y.Map<unknown>();
      item.set('id', newElId);
      item.set('type', el.type);
      item.set('x', el.x);
      item.set('y', el.y);
      item.set('w', el.w);
      item.set('h', el.h);
      item.set('zIndex', el.zIndex);
      if (el.text !== undefined) item.set('text', el.text);
      if (el.rows !== undefined) item.set('rowsJson', JSON.stringify(el.rows));
      if (el.tableColWidths !== undefined) {
        item.set('tableColWidthsJson', JSON.stringify(el.tableColWidths));
      }
      if (el.tableCellStyles !== undefined) {
        item.set('tableCellStylesJson', JSON.stringify(el.tableCellStyles));
      }
      if (el.fontSize !== undefined) item.set('fontSize', el.fontSize);
      if (el.fontWeight !== undefined) item.set('fontWeight', el.fontWeight);
      if (el.fontStyle !== undefined) item.set('fontStyle', el.fontStyle);
      if (el.textDecoration !== undefined) item.set('textDecoration', el.textDecoration);
      if (el.fontFamily !== undefined) item.set('fontFamily', el.fontFamily);
      if (el.textAlign !== undefined) item.set('textAlign', el.textAlign);
      if (el.verticalAlign !== undefined) item.set('verticalAlign', el.verticalAlign);
      if (el.lineHeight !== undefined) item.set('lineHeight', el.lineHeight);
      if (el.padding !== undefined) item.set('paddingJson', JSON.stringify(el.padding));
      if (el.color !== undefined) item.set('color', el.color);
      if (el.bgColor !== undefined) item.set('bgColor', el.bgColor);
      if (el.borderColor !== undefined) item.set('borderColor', el.borderColor);
      if (el.borderWidth !== undefined) item.set('borderWidth', el.borderWidth);
      if (el.borderRadius !== undefined) item.set('borderRadius', el.borderRadius);
      if (el.rotation !== undefined) item.set('rotation', el.rotation);
      if (el.src !== undefined) item.set('src', el.src);
      elOrder.push([newElId]);
      elMap.set(newElId, item);
    }

    sMap.set('elementOrder', elOrder);
    sMap.set('elementsMap', elMap);
    slidesMap.set(newSlideId, sMap);
    slideOrder.insert(idx + 1, [newSlideId]);
  });

  return newSlideId;
}

export function createSlideWithLayoutInYDoc(
  slidesYdoc: Y.Doc,
  layout: 'title' | 'title-content' | 'two-column' | 'section' | 'blank'
): string {
  const slideOrder = slidesYdoc.getArray<string>('slideOrder');
  const num = slideOrder.length + 1;
  if (layout === 'title') {
    return createSlideInYDoc(slidesYdoc, `Slide ${num}`);
  }
  const slideId = `slide-${Math.random().toString(36).slice(2, 10)}`;
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');

  const templates: Record<
    Exclude<typeof layout, 'title'>,
    Array<Omit<SlideElement, 'id'>>
  > = {
    'title-content': [
      {
        type: 'heading',
        x: 72,
        y: 52,
        w: 1136,
        h: 72,
        text: `Slide ${num} Title`,
        fontSize: 36,
        fontWeight: 'bold',
        textAlign: 'left',
        color: '#09090b',
        zIndex: 1,
      },
      {
        type: 'text',
        x: 72,
        y: 148,
        w: 1136,
        h: 480,
        text: '• First key point\n• Second key point\n• Third key point',
        fontSize: 22,
        fontWeight: 'normal',
        textAlign: 'left',
        color: '#27272a',
        lineHeight: 1.5,
        zIndex: 2,
      },
    ],
    'two-column': [
      {
        type: 'heading',
        x: 72,
        y: 52,
        w: 1136,
        h: 72,
        text: `Comparison — Slide ${num}`,
        fontSize: 34,
        fontWeight: 'bold',
        textAlign: 'left',
        color: '#09090b',
        zIndex: 1,
      },
      {
        type: 'text',
        x: 72,
        y: 156,
        w: 540,
        h: 460,
        text: 'Left column heading\n\n• Point A\n• Point B',
        fontSize: 20,
        fontWeight: 'normal',
        textAlign: 'left',
        color: '#27272a',
        zIndex: 2,
      },
      {
        type: 'text',
        x: 668,
        y: 156,
        w: 540,
        h: 460,
        text: 'Right column heading\n\n• Point C\n• Point D',
        fontSize: 20,
        fontWeight: 'normal',
        textAlign: 'left',
        color: '#27272a',
        zIndex: 3,
      },
    ],
    section: [
      {
        type: 'heading',
        x: 112,
        y: 260,
        w: 1056,
        h: 110,
        text: 'Section Header',
        fontSize: 52,
        fontWeight: 'bold',
        textAlign: 'center',
        color: '#09090b',
        zIndex: 1,
      },
      {
        type: 'text',
        x: 200,
        y: 380,
        w: 880,
        h: 64,
        text: 'Subtitle or topic description',
        fontSize: 24,
        fontWeight: 'normal',
        textAlign: 'center',
        color: '#52525b',
        zIndex: 2,
      },
    ],
    blank: [],
  };

  slidesYdoc.transact(() => {
    const sMap = new Y.Map<unknown>();
    sMap.set('id', slideId);
    sMap.set('title', `Slide ${num}`);
    sMap.set('background', '#ffffff');
    sMap.set('notes', '');

    const elOrder = new Y.Array<string>();
    const elMap = new Y.Map<Y.Map<unknown>>();
    for (const el of templates[layout]) {
      const elId = `el-${Math.random().toString(36).slice(2, 10)}`;
      const item = new Y.Map<unknown>();
      item.set('id', elId);
      item.set('type', el.type);
      item.set('x', el.x);
      item.set('y', el.y);
      item.set('w', el.w);
      item.set('h', el.h);
      item.set('zIndex', el.zIndex);
      if (el.text !== undefined) item.set('text', el.text);
      if (el.fontSize !== undefined) item.set('fontSize', el.fontSize);
      if (el.fontWeight !== undefined) item.set('fontWeight', el.fontWeight);
      if (el.textAlign !== undefined) item.set('textAlign', el.textAlign);
      if (el.lineHeight !== undefined) item.set('lineHeight', el.lineHeight);
      if (el.color !== undefined) item.set('color', el.color);
      elOrder.push([elId]);
      elMap.set(elId, item);
    }
    sMap.set('elementOrder', elOrder);
    sMap.set('elementsMap', elMap);
    slidesMap.set(slideId, sMap);
    slideOrder.push([slideId]);
  });

  return slideId;
}

export function addSlideElementInYDoc(
  slidesYdoc: Y.Doc,
  slideId: string,
  element: Omit<SlideElement, 'id'>
): string {
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');
  const sMap = slidesMap.get(slideId);
  const elId = `el-${Math.random().toString(36).slice(2, 10)}`;
  if (!sMap) return elId;

  slidesYdoc.transact(() => {
    const elOrder = sMap.get('elementOrder') as Y.Array<string>;
    const elMap = sMap.get('elementsMap') as Y.Map<Y.Map<unknown>>;
    const item = new Y.Map<unknown>();
    item.set('id', elId);
    item.set('type', element.type);
    item.set('x', element.x);
    item.set('y', element.y);
    item.set('w', element.w);
    item.set('h', element.h);
    item.set('zIndex', element.zIndex);
    if (element.text !== undefined) item.set('text', element.text);
    if (element.rows !== undefined) item.set('rowsJson', JSON.stringify(element.rows));
    if (element.tableColWidths !== undefined) {
      item.set('tableColWidthsJson', JSON.stringify(element.tableColWidths));
    }
    if (element.tableCellStyles !== undefined) {
      item.set('tableCellStylesJson', JSON.stringify(element.tableCellStyles));
    }
    if (element.fontSize !== undefined) item.set('fontSize', element.fontSize);
    if (element.fontWeight !== undefined) item.set('fontWeight', element.fontWeight);
    if (element.fontStyle !== undefined) item.set('fontStyle', element.fontStyle);
    if (element.textDecoration !== undefined) item.set('textDecoration', element.textDecoration);
    if (element.fontFamily !== undefined) item.set('fontFamily', element.fontFamily);
    if (element.textAlign !== undefined) item.set('textAlign', element.textAlign);
    if (element.verticalAlign !== undefined) item.set('verticalAlign', element.verticalAlign);
    if (element.lineHeight !== undefined) item.set('lineHeight', element.lineHeight);
    if (element.padding !== undefined) item.set('paddingJson', JSON.stringify(element.padding));
    if (element.color !== undefined) item.set('color', element.color);
    if (element.bgColor !== undefined) item.set('bgColor', element.bgColor);
    if (element.borderColor !== undefined) item.set('borderColor', element.borderColor);
    if (element.borderWidth !== undefined) item.set('borderWidth', element.borderWidth);
    if (element.borderRadius !== undefined) item.set('borderRadius', element.borderRadius);
    if (element.rotation !== undefined) item.set('rotation', element.rotation);
    if (element.src !== undefined) item.set('src', element.src);

    elMap.set(elId, item);
    elOrder.push([elId]);
  });

  return elId;
}

export function updateSlideElementInYDoc(
  slidesYdoc: Y.Doc,
  slideId: string,
  elementId: string,
  patch: Partial<SlideElement>
): void {
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');
  const sMap = slidesMap.get(slideId);
  if (!sMap) return;
  const elMap = sMap.get('elementsMap') as Y.Map<Y.Map<unknown>> | undefined;
  const item = elMap?.get(elementId);
  if (!item) return;

  slidesYdoc.transact(() => {
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'rows' && v !== undefined) {
        item.set('rowsJson', JSON.stringify(v));
      } else if (k === 'tableColWidths' && v !== undefined) {
        item.set('tableColWidthsJson', JSON.stringify(v));
      } else if (k === 'tableCellStyles' && v !== undefined) {
        item.set('tableCellStylesJson', JSON.stringify(v));
      } else if (k === 'padding' && v !== undefined) {
        item.set('paddingJson', JSON.stringify(v));
      } else if (v !== undefined) {
        item.set(k, v);
      }
    }
  });
}

export function deleteSlideElementInYDoc(
  slidesYdoc: Y.Doc,
  slideId: string,
  elementId: string
): void {
  const slidesMap = slidesYdoc.getMap<Y.Map<unknown>>('slidesMap');
  const sMap = slidesMap.get(slideId);
  if (!sMap) return;
  const elOrder = sMap.get('elementOrder') as Y.Array<string>;
  const elMap = sMap.get('elementsMap') as Y.Map<Y.Map<unknown>>;

  slidesYdoc.transact(() => {
    const idx = elOrder.toArray().indexOf(elementId);
    if (idx !== -1) elOrder.delete(idx, 1);
    elMap.delete(elementId);
  });
}
