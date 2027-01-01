import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  FolderOpen,
  Lock,
  MessageSquare,
  Mic,
  MicOff,
  MonitorOff,
  Shield,
  Users,
  X,
} from 'lucide-react';
import {
  downloadRoomExport,
  importDocxFile,
  importPptxFile,
  translateSpeechText,
} from '@/services/api';
import { getAudioPreferences, saveAudioPreferences } from '@/services/audioPrefs';
import {
  type CameraDeviceInfo,
  CameraManager,
  describeCameraError,
  listCameraDevices,
  selectQualityTier,
  VIDEO_QUALITY_PROFILES,
  type VideoQualityTier,
} from '@/services/cameraManager';
import { base64ToBytes, RoomRealtimeClient } from '@/services/roomClient';
import { ScreenShareManager } from '@/services/screenShare';
import { getSupabaseAccessToken, supabase } from '@/services/supabase';
import { type AudioDeviceInfo, VoiceEngine } from '@/services/voiceEngine';
import type {
  CaptionEntry,
  LaserCursor,
  MeetingReaction,
  Participant,
  RoomSnapshot,
  StageBackgroundEffect,
  StageViewLayout,
  ToastNotice,
} from '@/types';
import {
  canProposeFileChange,
  effectiveCanEditDoc,
  effectiveCanEditSlides,
  effectiveCanSpeak,
  effectiveCanUseTools,
  getFileController,
  getFileShareSettings,
  isFileController,
} from '@/lib/permissions';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { LoadingCard, LoadingSpinner } from '@/components/ui/empty-state';
import { AddPeopleDialog } from './AddPeopleDialog';
import { ChatPanel } from './ChatPanel';
import { HostControllerPanel } from './HostControllerPanel';
import { MeetingBottomBar, type MoreMenuAction } from './MeetingBottomBar';
import { MeetingFilesPanel } from './MeetingFilesPanel';
import { type ActiveMeetingModal, MeetingModals } from './MeetingModals';
import { ParticipantsPanel } from './ParticipantsPanel';
import { SlideWorkspace } from './SlideWorkspace';
import {
  getNetworkBannerState,
  MediaErrorBanner,
  NetworkStatusBanner,
} from './StatusBanners';
import { LiveVideoElement, UsersStageGrid } from './UsersStageGrid';
import { WordWorkspace } from './WordWorkspace';

interface MeetingRoomProps {
  token: string;
  initialParticipantId: string;
  initialRoom: RoomSnapshot;
  isGuest?: boolean;
  onLeaveRoom: () => void;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionResultEventLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechRecognitionResultEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function getBackgroundOverlayClass(effect: StageBackgroundEffect): string {
  switch (effect) {
    case 'aurora':
      return 'bg-gradient-to-br from-violet-400/20 via-fuchsia-300/15 to-cyan-300/20 backdrop-blur-[2px]';
    case 'mist':
      return 'bg-white/25 backdrop-blur-xs';
    case 'deep':
      return 'bg-indigo-950/20 backdrop-blur-xs';
    default:
      return '';
  }
}

export function MeetingRoom({
  token,
  initialParticipantId,
  initialRoom,
  isGuest = false,
  onLeaveRoom,
}: MeetingRoomProps) {
  const [room, setRoom] = useState<RoomSnapshot>(initialRoom);
  const [selfId, setSelfId] = useState(initialParticipantId);
  const [stageMode, setStageMode] = useState<'users' | 'screen' | 'doc' | 'slides'>('users');
  const [rightTab, setRightTab] = useState<'host' | 'participants' | 'chat' | 'files'>('participants');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [followPresenter, setFollowPresenter] = useState(true);
  const [connStatus, setConnStatus] = useState<
    'connecting' | 'connected' | 'reconnecting' | 'closed'
  >('connecting');

  const [micMuted, setMicMuted] = useState(true);
  const [micMode, setMicMode] = useState<'pending' | 'live' | 'listen-only' | 'test-tone'>(
    'pending'
  );
  const [audioDevices, setAudioDevices] = useState<AudioDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [cameraDevices, setCameraDevices] = useState<CameraDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState('');
  const [localCameraStream, setLocalCameraStream] = useState<MediaStream | null>(null);
  const [remoteCameras, setRemoteCameras] = useState<Record<string, MediaStream>>({});
  const [audioOnlyMode, setAudioOnlyMode] = useState<boolean>(
    () => getAudioPreferences().audioOnlyMode
  );
  const [videoQuality, setVideoQuality] = useState<VideoQualityTier>('high');
  const [weakNetworkReason, setWeakNetworkReason] = useState<string | null>(null);
  const [weakNetworkDismissed, setWeakNetworkDismissed] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [micIssue, setMicIssue] = useState<{
    message: string;
    isPermissionDenied: boolean;
  } | null>(null);
  const [camIssue, setCamIssue] = useState<{
    message: string;
    isPermissionDenied: boolean;
  } | null>(null);
  const [pttActive, setPttActive] = useState(false);

  const [viewLayout, setViewLayout] = useState<StageViewLayout>('auto');
  const [pinnedUserId, setPinnedUserId] = useState<string | null>(null);
  const [bgEffect, setBgEffect] = useState<StageBackgroundEffect>('default');
  const [activeModal, setActiveModal] = useState<ActiveMeetingModal>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPipOpen, setIsPipOpen] = useState(false);

  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [remoteScreens, setRemoteScreens] = useState<Record<string, MediaStream>>({});
  const [remoteShareMeta, setRemoteShareMeta] = useState<{
    userId: string;
    userName: string;
  } | null>(null);

  const [reactions, setReactions] = useState<MeetingReaction[]>([]);
  const [captionsEnabled, setCaptionsEnabled] = useState(false);
  const [translateEnabled, setTranslateEnabled] = useState(false);
  const [speakTranslation, setSpeakTranslation] = useState(false);
  const [sourceLang, setSourceLang] = useState('en-US');
  const [targetLang, setTargetLang] = useState('hi');
  const [captionLines, setCaptionLines] = useState<CaptionEntry[]>([]);
  const [interimCaption, setInterimCaption] = useState('');

  const [laserCursors, setLaserCursors] = useState<LaserCursor[]>([]);
  const [notices, setNotices] = useState<ToastNotice[]>([]);
  const [addOthersOpen, setAddOthersOpen] = useState(false);
  const [kickedReason, setKickedReason] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [supabaseToken, setSupabaseToken] = useState('');
  const [exportingFormat, setExportingFormat] = useState<'docx' | 'pptx' | null>(null);
  const [importingFileWs, setImportingFileWs] = useState<'doc' | 'slides' | null>(null);
  const [docResolvedSignal, setDocResolvedSignal] = useState(0);
  const [slidesResolvedSignal, setSlidesResolvedSignal] = useState(0);

  const clientRef = useRef<RoomRealtimeClient | null>(null);
  const voiceRef = useRef<VoiceEngine | null>(null);
  const cameraRef = useRef<CameraManager | null>(null);
  const screenRef = useRef<ScreenShareManager | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const roomRef = useRef<RoomSnapshot>(initialRoom);
  const translateRef = useRef({
    translateEnabled: false,
    speakTranslation: false,
    targetLang: 'hi',
  });

  roomRef.current = room;
  translateRef.current = {
    translateEnabled,
    speakTranslation,
    targetLang,
  };

  useEffect(() => {
    void getSupabaseAccessToken().then((tok) => setSupabaseToken(tok || ''));
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_evt, session) => {
      setSupabaseToken(session?.access_token ?? '');
    });
    return () => subscription.unsubscribe();
  }, []);

  // Keep participants in sync immediately when someone joins via Edge Function (voxboard-rooms)
  useEffect(() => {
    if (isGuest) return;
    let cancelled = false;
    let timer: number | null = null;
    let channel: ReturnType<typeof supabase.channel> | null = null;

    const triggerSync = () => {
      if (cancelled) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        if (!cancelled) {
          clientRef.current?.sendSyncParticipants();
        }
      }, 200);
    };

    void getSupabaseAccessToken()
      .then((tok) => {
        if (cancelled || !tok) return;
        void supabase.realtime.setAuth(tok);
        channel = supabase
          .channel(`room-participants-${initialRoom.id}-${Math.random().toString(36).slice(2, 8)}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'participants',
              filter: `room_id=eq.${initialRoom.id}`,
            },
            triggerSync
          )
          .subscribe();
      })
      .catch(() => {
        // ignore offline realtime setup failures; WS sync remains active
      });

    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
      if (channel) {
        void supabase.removeChannel(channel);
      }
    };
  }, [initialRoom.id]);

  const pushNotice = useCallback((level: ToastNotice['level'], message: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    setNotices((prev) => [...prev.slice(-3), { id, level, message }]);
    window.setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, 4500);
  }, []);

  const appendIncomingCaption = useCallback(async (incoming: CaptionEntry) => {
    const {
      translateEnabled: shouldTranslate,
      speakTranslation: shouldSpeak,
      targetLang: dstLang,
    } = translateRef.current;

    let finalEntry = incoming;
    const srcShort = incoming.sourceLang.split('-')[0].toLowerCase();

    if (!isGuest && shouldTranslate && srcShort !== dstLang.toLowerCase()) {
      try {
        const res = await translateSpeechText({
          text: incoming.text,
          sourceLang: incoming.sourceLang,
          targetLang: dstLang,
        });
        finalEntry = {
          ...incoming,
          translatedText: res.translatedText,
          targetLang: dstLang,
        };
        if (shouldSpeak && 'speechSynthesis' in window) {
          const utterance = new SpeechSynthesisUtterance(res.translatedText);
          utterance.lang = dstLang;
          window.speechSynthesis.speak(utterance);
        }
      } catch {
        // fallback cleanly to original caption line
      }
    }

    setCaptionLines((prev) => [...prev.slice(-3), finalEntry]);
  }, [isGuest]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const netConn = (
      navigator as Navigator & {
        connection?: {
          effectiveType?: string;
          downlink?: number;
          rtt?: number;
          saveData?: boolean;
          addEventListener?: (type: string, cb: () => void) => void;
          removeEventListener?: (type: string, cb: () => void) => void;
        };
      }
    ).connection;
    const syncNetwork = () => {
      if (!netConn) return;
      const decision = selectQualityTier({
        effectiveType: netConn.effectiveType ?? null,
        downlinkMbps: typeof netConn.downlink === 'number' ? netConn.downlink : null,
        rttMs: typeof netConn.rtt === 'number' ? netConn.rtt : null,
        saveData: Boolean(netConn.saveData),
      });
      if (decision.tier === 'high') {
        setWeakNetworkReason(null);
        setWeakNetworkDismissed(false);
      } else {
        setWeakNetworkReason((prev) => {
          if (prev !== decision.reason) setWeakNetworkDismissed(false);
          return decision.reason;
        });
      }
    };
    syncNetwork();
    netConn?.addEventListener?.('change', syncNetwork);

    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      netConn?.removeEventListener?.('change', syncNetwork);
    };
  }, []);

  useEffect(() => {
    const client = new RoomRealtimeClient(token, {}, { isGuest });
    const voice = new VoiceEngine(client, initialParticipantId, (st) => {
      setMicMuted(st.muted);
      setMicMode(st.micMode);
      if (st.micMode === 'live') {
        setMicIssue(null);
      }
      if (st.error) {
        if (st.micMode === 'listen-only') {
          setMicIssue({
            message: st.error,
            isPermissionDenied: Boolean(st.isPermissionDenied),
          });
        } else {
          pushNotice('warning', st.error);
        }
      }
    });
    const screen = new ScreenShareManager(client, initialParticipantId, {
      onLocalStream: (stream) => {
        setLocalScreenStream(stream);
        setStageMode(stream ? 'screen' : 'users');
      },
      onRemoteStream: (userId, stream) => {
        setRemoteScreens((prev) => {
          const next = { ...prev };
          if (stream) {
            next[userId] = stream;
          } else {
            delete next[userId];
          }
          return next;
        });
        if (stream) {
          setStageMode('screen');
        }
      },
    });
    const camera = new CameraManager(client, initialParticipantId, {
      onLocalStream: (stream) => {
        setLocalCameraStream(stream);
        if (stream) setCamIssue(null);
      },
      onRemoteStream: (userId, stream) => {
        setRemoteCameras((prev) => {
          const next = { ...prev };
          if (stream) next[userId] = stream;
          else delete next[userId];
          return next;
        });
      },
      onQualityChange: (tier, reason) => {
        setVideoQuality(tier);
        if (reason) {
          setWeakNetworkReason(reason);
          setWeakNetworkDismissed(false);
          pushNotice(
            'warning',
            `${reason} — lowered video quality to ${VIDEO_QUALITY_PROFILES[tier].label}.`
          );
        } else if (tier === 'high') {
          setWeakNetworkReason(null);
          setWeakNetworkDismissed(false);
          pushNotice('info', `Network recovered — video quality restored to ${VIDEO_QUALITY_PROFILES[tier].label}.`);
        }
      },
    });
    setVideoQuality(camera.getQualityTier());

    clientRef.current = client;
    voiceRef.current = voice;
    cameraRef.current = camera;
    screenRef.current = screen;

    client.updateEvents({
      onConnectionStatus: (st) => setConnStatus(st),
      onSnapshot: (snapshot, nextSelfId) => {
        setRoom(snapshot);
        setSelfId(nextSelfId);
        const me = snapshot.participants.find((p) => p.id === nextSelfId);
        if (me) {
          client.setLocalUserAwareness({
            userId: me.id,
            name: me.name,
            color: me.color,
          });
        }
        voice.syncRoomState(snapshot.participants, snapshot.policies);
        const onlineIds = snapshot.participants.filter((p) => p.online).map((p) => p.id);
        voice.connectToPeers(onlineIds);
        camera.connectToPeers(onlineIds);
      },
      onVoiceUpdate: ({ userId, isMuted, isSpeaking, audioLevel }) => {
        setRoom((prev) => {
          const updatedParticipants = prev.participants.map((p) =>
            p.id === userId ? { ...p, isMuted, isSpeaking, audioLevel } : p
          );
          voice.syncRoomState(updatedParticipants, prev.policies);
          return { ...prev, participants: updatedParticipants };
        });
      },
      onCameraUpdate: ({ userId, isVideoOn }) => {
        setRoom((prev) => ({
          ...prev,
          participants: prev.participants.map((p) =>
            p.id === userId ? { ...p, isVideoOn } : p
          ),
        }));
        if (!isVideoOn) {
          camera.handleRemoteCameraOff(userId);
          setRemoteCameras((prev) => {
            if (!(userId in prev)) return prev;
            const next = { ...prev };
            delete next[userId];
            return next;
          });
        }
      },
      onPeerJoined: (peerId) => {
        setRoom((prev) => ({
          ...prev,
          participants: prev.participants.map((p) =>
            p.id === peerId ? { ...p, online: true } : p
          ),
        }));
        voice.handlePeerJoined(peerId);
        void camera.handlePeerJoined(peerId);
        void screen.handlePeerJoined(peerId);
      },
      onPeerLeft: (peerId) => {
        setRoom((prev) => ({
          ...prev,
          participants: prev.participants.map((p) =>
            p.id === peerId
              ? {
                  ...p,
                  online: false,
                  isMuted: true,
                  isVideoOn: false,
                  isSpeaking: false,
                  audioLevel: 0,
                  handRaised: false,
                  handRaisedAt: null,
                }
              : p
          ),
        }));
        setPinnedUserId((prev) => (prev === peerId ? null : prev));
        voice.handlePeerLeft(peerId);
        camera.handlePeerLeft(peerId);
        screen.handlePeerLeft(peerId);
        setRemoteShareMeta((prev) => (prev?.userId === peerId ? null : prev));
      },
      onWebRtcSignal: (fromId, sig) => {
        void voice.handleSignal(fromId, sig);
        void camera.handleSignal(fromId, sig);
        void screen.handleSignal(fromId, sig);
      },
      onLaserPointer: (cursor) => {
        setLaserCursors((prev) => {
          const rest = prev.filter((c) => c.userId !== cursor.userId);
          return cursor.active ? [...rest, cursor] : rest;
        });
      },
      onChatMessage: (msg) => {
        setRoom((prev) => ({
          ...prev,
          chat: prev.chat.some((c) => c.id === msg.id) ? prev.chat : [...prev.chat, msg],
        }));
      },
      onChatUpdated: (messageId, isDecision) => {
        setRoom((prev) => ({
          ...prev,
          chat: prev.chat.map((c) => (c.id === messageId ? { ...c, isDecision } : c)),
        }));
      },
      onForceFollowSync: (presenter, sharedBy) => {
        setFollowPresenter(true);
        setStageMode(presenter.activeWorkspace);
        setRoom((prev) => ({ ...prev, presenter }));
        if (sharedBy) {
          pushNotice(
            'info',
            presenter.activeWorkspace === 'doc'
              ? `${sharedBy} is showing the Word document to everyone.`
              : `${sharedBy} is showing Slide ${presenter.activeSlideIndex + 1} to everyone.`
          );
        } else {
          pushNotice('info', 'Synchronized to presenter view.');
        }
      },
      onFileShareStopped: (presenter, stoppedById, stoppedBy) => {
        setRoom((prev) => ({ ...prev, presenter }));
        if (stoppedById && stoppedById !== initialParticipantId) {
          setStageMode('users');
          pushNotice(
            'info',
            `${stoppedBy || 'Controller'} stopped showing the file. Anyone can share and become Controller.`
          );
        } else {
          pushNotice(
            'info',
            'Stopped showing this file. Anyone can now share and become Controller.'
          );
        }
      },
      onPermissionRequested: (req) => {
        pushNotice(
          'info',
          `${req.authorName} requested permission to edit ${req.workspace === 'doc' ? 'Word' : 'Slides'}.`
        );
      },
      onFileChangeResolved: ({ workspace, decision }) => {
        if (decision === 'approve') {
          if (workspace === 'doc') setDocResolvedSignal((n) => n + 1);
          else setSlidesResolvedSignal((n) => n + 1);
        }
      },
      onActiveFileOpened: ({ workspace, title }) => {
        setStageMode(workspace);
        setFollowPresenter(false);
        pushNotice('info', `Opened "${title}".`);
      },
      onHostNotice: (n) => pushNotice(n.level, n.message),
      onReaction: (reaction) => {
        setReactions((prev) => [...prev.slice(-8), reaction]);
        window.setTimeout(() => {
          setReactions((prev) => prev.filter((r) => r.id !== reaction.id));
        }, 3500);
      },
      onCaptionLine: (caption) => {
        void appendIncomingCaption(caption);
      },
      onScreenShareState: ({ userId, userName, active }) => {
        if (userId === initialParticipantId) return;
        setRemoteShareMeta(active ? { userId, userName } : null);
        if (!active) {
          setRemoteScreens((prev) => {
            const next = { ...prev };
            delete next[userId];
            return next;
          });
        }
      },
      onKicked: (reason) => setKickedReason(reason),
      onForceMuted: ({ targetUserId, reason }) => {
        if (!targetUserId || targetUserId === initialParticipantId) {
          voice.setMuted(true);
          if (reason) pushNotice('warning', reason);
        }
      },
      onMeetingEnded: (endedAt) => {
        setRoom((prev) => ({ ...prev, status: 'ENDED', endedAt }));
      },
    });

    const prefs = getAudioPreferences();
    if (prefs.defaultMicDeviceId) {
      setSelectedDeviceId(prefs.defaultMicDeviceId);
    }
    if (prefs.defaultCameraDeviceId) {
      setSelectedCameraId(prefs.defaultCameraDeviceId);
    }
    if (prefs.audioOnlyMode) {
      camera.setAudioOnly(true);
    }
    void voice.initMicrophone(prefs.defaultMicDeviceId || undefined).then(async () => {
      const [devs, cams] = await Promise.all([
        voice.listInputDevices(),
        listCameraDevices(),
      ]);
      setAudioDevices(devs);
      setCameraDevices(cams);
      if (!prefs.joinMuted) {
        voice.setMuted(false);
      }
      if (!prefs.joinCameraOff && !prefs.audioOnlyMode) {
        const peerIds = roomRef.current.participants
          .filter((p) => p.online && p.id !== initialParticipantId)
          .map((p) => p.id);
        camera
          .startCamera(peerIds, prefs.defaultCameraDeviceId || undefined)
          .then(async () => {
            setCameraDevices(await listCameraDevices());
          })
          .catch((err) => {
            const detail = describeCameraError(err);
            setCamIssue({
              message: detail.message,
              isPermissionDenied: detail.isPermissionDenied,
            });
          });
      }
    });

    const handlePageHide = () => {
      clientRef.current?.sendLeaveMeeting();
    };
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (clientRef.current?.hasUnsyncedWork()) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      screen.destroy();
      camera.destroy();
      voice.destroy();
      client.destroy();
      clientRef.current = null;
      voiceRef.current = null;
      cameraRef.current = null;
      screenRef.current = null;
    };
  }, [token, initialParticipantId, isGuest, pushNotice, appendIncomingCaption]);

  // Web Speech API listener when Live Captions or Translate Speech is enabled
  useEffect(() => {
    const active = captionsEnabled || translateEnabled;
    if (!active) {
      setInterimCaption('');
      return;
    }

    const SpeechRec = getSpeechRecognitionCtor();
    if (!SpeechRec) return;

    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = sourceLang;
    let stopped = false;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const txt = res[0]?.transcript?.trim() ?? '';
        if (!txt) continue;
        if (res.isFinal) {
          clientRef.current?.sendCaptionLine(txt, sourceLang);
          setInterimCaption('');
        } else {
          interim += `${txt} `;
        }
      }
      if (interim.trim()) setInterimCaption(interim.trim());
    };

    rec.onerror = () => {
      // keep silent; manual caption fallback remains ready
    };

    rec.onend = () => {
      if (!stopped) {
        try {
          rec.start();
        } catch {
          // ignore restart error
        }
      }
    };

    try {
      rec.start();
    } catch {
      // ignore permission/availability error
    }

    return () => {
      stopped = true;
      try {
        rec.stop();
      } catch {
        // ignore stop error
      }
    };
  }, [captionsEnabled, translateEnabled, sourceLang]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    const updateTimer = () => {
      const current = Date.now();
      const end = room.endedAt ?? current;
      setElapsedSec(Math.max(0, Math.floor((end - room.createdAt) / 1000)));
    };
    updateTimer();
    const t = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(t);
  }, [room.createdAt, room.endedAt]);

  const activeRemoteScreenEntry = useMemo(() => {
    const entries = Object.entries(remoteScreens);
    if (entries.length === 0) return null;
    const [uid, stream] = entries[0];
    return { uid, stream };
  }, [remoteScreens]);

  const displayedScreenStream = localScreenStream || activeRemoteScreenEntry?.stream || null;

  useEffect(() => {
    if (screenVideoRef.current) {
      screenVideoRef.current.srcObject = displayedScreenStream;
    }
  }, [displayedScreenStream, stageMode]);

  const self = useMemo<Participant>(() => {
    return (
      room.participants.find((p) => p.id === selfId) ?? {
        id: selfId,
        authUserId: '',
        roomId: room.id,
        email: '',
        name: 'Participant',
        color: '#2563eb',
        role: 'VIEWER',
        canSpeak: false,
        forceMuted: false,
        isMuted: true,
        isSpeaking: false,
        audioLevel: 0,
        handRaised: false,
        handRaisedAt: null,
        canEditDoc: false,
        canEditSlide: false,
        online: true,
        joinedAt: Date.now(),
      }
    );
  }, [room.participants, room.id, selfId]);

  const isController = self.role === 'HOST' || self.role === 'CO_HOST';
  const isPresenterOrHost = isController || self.id === room.presenter.presenterId;
  const docController = getFileController(room.presenter, 'doc');
  const slidesController = getFileController(room.presenter, 'slides');
  const isDocController = isFileController(room, self, 'doc');
  const isSlidesController = isFileController(room, self, 'slides');
  const docOtherControllerName =
    docController && !isDocController ? docController.controllerName || 'Controller' : undefined;
  const slidesOtherControllerName =
    slidesController && !isSlidesController
      ? slidesController.controllerName || 'Controller'
      : undefined;
  const docShareSettings = getFileShareSettings(room.presenter, 'doc');
  const slidesShareSettings = getFileShareSettings(room.presenter, 'slides');
  const canUseTools = effectiveCanUseTools(room, self);
  const canEditDoc = effectiveCanEditDoc(room, self);
  const canEditSlides = effectiveCanEditSlides(room, self);
  const canProposeDoc = canProposeFileChange(room, self, 'doc');
  const canProposeSlides = canProposeFileChange(room, self, 'slides');
  const canSpeak = effectiveCanSpeak(room, self);
  const allPendingChanges = room.pendingFileChanges ?? [];
  const docPendingChanges = allPendingChanges.filter((c) => c.workspace === 'doc');
  const slidesPendingChanges = allPendingChanges.filter((c) => c.workspace === 'slides');
  const docUndoCount = (room.commitHistory ?? []).filter((c) => c.workspace === 'doc').length;
  const slidesUndoCount = (room.commitHistory ?? []).filter((c) => c.workspace === 'slides').length;
  const meetingFiles = room.meetingFiles ?? [];
  const activeDocFile = meetingFiles.find((f) => f.id === room.presenter.activeDocFileId);
  const activeSlidesFile = meetingFiles.find((f) => f.id === room.presenter.activeSlidesFileId);

  const getRestrictedReason = (workspace: 'doc' | 'slides'): string | undefined => {
    const wsSettings = workspace === 'doc' ? docShareSettings : slidesShareSettings;
    const isWsController = workspace === 'doc' ? isDocController : isSlidesController;
    if (
      room.presenter.isSharing &&
      room.presenter.activeWorkspace === workspace &&
      !isWsController &&
      wsSettings.editMode === 'selected' &&
      !wsSettings.allowedEditorIds.includes(selfId) &&
      (!self.authUserId || !wsSettings.allowedEditorIds.includes(self.authUserId))
    ) {
      return 'Only selected users can edit this shared file.';
    }
    return undefined;
  };

  useEffect(() => {
    if (!canUseTools && (stageMode === 'doc' || stageMode === 'slides')) {
      setStageMode('users');
      pushNotice('warning', 'Host restricted Word & PPT tools access.');
    }
  }, [canUseTools, stageMode, pushNotice]);

  const toggleMic = useCallback(() => {
    if (!voiceRef.current) return;
    voiceRef.current.setMuted(!voiceRef.current.isMuted());
  }, []);

  const setAudioOnlyEnabled = useCallback(
    (enabled: boolean) => {
      setAudioOnlyMode(enabled);
      saveAudioPreferences({ audioOnlyMode: enabled });
      const activeVideoPeerIds = roomRef.current.participants
        .filter((p) => p.online && p.id !== selfId && p.isVideoOn)
        .map((p) => p.id);
      cameraRef.current?.setAudioOnly(enabled, activeVideoPeerIds);
      if (enabled) {
        setRemoteCameras({});
        pushNotice('info', 'Audio-only mode enabled — video paused to save bandwidth.');
      } else {
        pushNotice('info', 'Audio-only mode disabled — video re-enabled.');
      }
    },
    [selfId, pushNotice]
  );

  const toggleCam = useCallback(() => {
    if (audioOnlyMode) {
      pushNotice('info', 'Audio-only mode is on. Disable it to turn on your camera.');
      return;
    }
    const cam = cameraRef.current;
    if (!cam) return;
    if (cam.isActive()) {
      cam.stopCamera();
      return;
    }
    const peerIds = roomRef.current.participants
      .filter((p) => p.online && p.id !== selfId)
      .map((p) => p.id);
    void cam
      .startCamera(peerIds, selectedCameraId || undefined)
      .then(async () => {
        setCamIssue(null);
        setCameraDevices(await listCameraDevices());
      })
      .catch((err) => {
        const detail = describeCameraError(err);
        setCamIssue({
          message: detail.message,
          isPermissionDenied: detail.isPermissionDenied,
        });
      });
  }, [audioOnlyMode, selfId, selectedCameraId, pushNotice]);

  const toggleHand = useCallback(() => {
    clientRef.current?.sendRaiseHand(!self.handRaised);
  }, [self.handRaised]);

  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        target.isContentEditable
      );
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (e.code === 'KeyM' && !e.repeat) {
        e.preventDefault();
        toggleMic();
      } else if (e.code === 'KeyV' && !e.repeat) {
        e.preventDefault();
        toggleCam();
      } else if (e.code === 'KeyH' && !e.repeat) {
        e.preventDefault();
        toggleHand();
      } else if (
        e.code === 'Space' &&
        !e.repeat &&
        getAudioPreferences().pushToTalk &&
        voiceRef.current?.isMuted()
      ) {
        e.preventDefault();
        if (voiceRef.current.setMuted(false)) setPttActive(true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && pttActive) {
        e.preventDefault();
        voiceRef.current?.setMuted(true);
        setPttActive(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [toggleMic, toggleCam, toggleHand, pttActive]);

  const presenterParticipant = room.participants.find(
    (p) => p.id === room.presenter.presenterId
  );

  const formattedTime = `${String(Math.floor(elapsedSec / 3600)).padStart(2, '0')}:${String(
    Math.floor((elapsedSec % 3600) / 60)
  ).padStart(2, '0')}:${String(elapsedSec % 60).padStart(2, '0')}`;

  const switchStageTool = (mode: 'users' | 'doc' | 'slides') => {
    if ((mode === 'doc' || mode === 'slides') && !canUseTools) {
      pushNotice('warning', 'Word & PPT tools access restricted by host.');
      return;
    }
    if (mode !== 'users' && room.policies.lockFreeRoam && !isPresenterOrHost) {
      pushNotice('warning', 'Host locked participants to presenter view.');
      return;
    }
    setStageMode(mode);
    if ((mode === 'doc' || mode === 'slides') && isPresenterOrHost) {
      clientRef.current?.sendPresenterNav(mode, room.presenter.activeSlideIndex);
    } else if (followPresenter && mode !== 'users') {
      setFollowPresenter(false);
    }
  };

  const handleToggleScreenShare = async () => {
    if (!screenRef.current) return;
    if (localScreenStream) {
      screenRef.current.stopShare();
      return;
    }
    try {
      const peerIds = roomRef.current.participants
        .filter((p) => p.online && p.id !== selfId)
        .map((p) => p.id);
      await screenRef.current.startShare(peerIds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start screen sharing.';
      pushNotice('warning', msg);
    }
  };

  const handleShareCurrentFile = (workspace: 'doc' | 'slides', slideIndex = 0) => {
    if (!clientRef.current) return;
    if (!canUseTools) {
      pushNotice('warning', 'Tools access restricted by host.');
      return;
    }
    setFollowPresenter(true);
    clientRef.current.sendShareFileView(workspace, slideIndex);
  };

  const handleStopShareCurrentFile = (workspace: 'doc' | 'slides') => {
    clientRef.current?.sendStopFileView(workspace);
  };

  useEffect(() => {
    if (!isController) {
      setAddOthersOpen(false);
      if (rightTab === 'host') {
        setRightTab('participants');
      }
    }
  }, [isController, rightTab]);

  const handleImportFileFromPanel = useCallback(
    async (workspace: 'doc' | 'slides', file: File) => {
      if (isGuest) {
        pushNotice('warning', 'Sign in to import files into this meeting.');
        return;
      }
      const MAX_BYTES = 10 * 1024 * 1024;
      if (file.size > MAX_BYTES) {
        pushNotice('error', 'File exceeds the 10 MB size limit.');
        return;
      }
      setImportingFileWs(workspace);
      try {
        if (workspace === 'doc') {
          const res = await importDocxFile(room.code, token, file);
          if (res.docUpdateBase64) {
            clientRef.current?.applyRemoteDocUpdate(base64ToBytes(res.docUpdateBase64));
          }
          setStageMode('doc');
          pushNotice(
            'info',
            `Saved "${res.fileTitle || file.name}" to Files. You are its Controller.`
          );
        } else {
          const res = await importPptxFile(room.code, token, file);
          if (res.slidesUpdateBase64) {
            clientRef.current?.applyRemoteSlidesUpdate(base64ToBytes(res.slidesUpdateBase64));
          }
          setStageMode('slides');
          pushNotice(
            'info',
            `Saved "${res.fileTitle || file.name}" to Files. You are its Controller.`
          );
        }
      } catch (err) {
        pushNotice('error', err instanceof Error ? err.message : 'Failed to import file');
      } finally {
        setImportingFileWs(null);
      }
    },
    [room.code, token, isGuest, pushNotice]
  );

  const handleToggleDrawerTab = (tab: 'host' | 'participants' | 'chat' | 'files') => {
    if (tab === 'host' && !isController) return;
    if (drawerOpen && rightTab === tab) {
      setDrawerOpen(false);
    } else {
      setRightTab(tab);
      setDrawerOpen(true);
    }
  };

  const handleMoreAction = async (action: MoreMenuAction) => {
    if (action === 'full-screen') {
      try {
        if (!document.fullscreenElement) {
          await document.documentElement.requestFullscreen();
        } else {
          await document.exitFullscreen();
        }
      } catch {
        pushNotice('warning', 'Fullscreen is unavailable in this browser window.');
      }
      return;
    }
    if (action === 'pip') {
      setIsPipOpen((prev) => !prev);
      return;
    }
    setActiveModal(action);
  };

  const handleEndedExport = async (format: 'docx' | 'pptx') => {
    setExportingFormat(format);
    try {
      await downloadRoomExport(room.code, format, token, isGuest);
    } catch (err) {
      pushNotice('error', err instanceof Error ? err.message : `Failed to export .${format}`);
    } finally {
      setExportingFormat(null);
    }
  };

  const handleLeaveRoom = useCallback(() => {
    clientRef.current?.sendLeaveMeeting();
    onLeaveRoom();
  }, [onLeaveRoom]);

  const activeParticipants = useMemo(
    () => room.participants.filter((p) => p.online || p.id === selfId),
    [room.participants, selfId]
  );

  const cameraStreams = useMemo<Record<string, MediaStream>>(() => {
    if (audioOnlyMode) return {};
    const map: Record<string, MediaStream> = { ...remoteCameras };
    if (localCameraStream) map[selfId] = localCameraStream;
    return map;
  }, [audioOnlyMode, remoteCameras, localCameraStream, selfId]);

  const activeCameraTiles = useMemo(
    () =>
      activeParticipants.filter(
        (p) => cameraStreams[p.id]?.getVideoTracks().some((t) => t.readyState === 'live')
      ),
    [activeParticipants, cameraStreams]
  );

  const pendingCount =
    room.waitingRoom.length + activeParticipants.filter((p) => p.handRaised).length;
  const client = clientRef.current;
  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const screenPresenterName = localScreenStream
    ? `${self.name} (You)`
    : remoteShareMeta?.userName ||
      room.participants.find((p) => p.id === activeRemoteScreenEntry?.uid)?.name ||
      'Presenter';

  const pipFeaturedParticipant =
    activeParticipants.find((p) => p.id === pinnedUserId) ||
    activeParticipants.find((p) => p.isSpeaking && !p.isMuted && p.id !== selfId) ||
    self;

  const networkBanner = getNetworkBannerState({
    isOnline,
    connStatus,
    videoQuality,
    weakReason: weakNetworkReason,
    audioOnly: audioOnlyMode,
    hasLocalCamera: Boolean(localCameraStream),
  });
  const showNetworkBanner =
    Boolean(networkBanner) && (networkBanner!.kind !== 'weak' || !weakNetworkDismissed);

  return (
    <div className="relative flex-1 flex flex-col min-w-0 min-h-0 bg-transparent text-slate-900">
      {/* Optional ambient backdrop effect */}
      {bgEffect !== 'default' && (
        <div
          aria-hidden="true"
          className={`pointer-events-none fixed inset-0 z-0 transition-all duration-300 ${getBackgroundOverlayClass(
            bgEffect
          )}`}
        />
      )}

      {/* Main Meeting Stage + On-Demand Right Drawer */}
      <div className="relative z-10 flex-1 flex min-h-0">
        <section className="relative flex-1 flex flex-col min-w-0 min-h-0">
          {(showNetworkBanner || micIssue || camIssue) && (
            <div className="no-print shrink-0 px-3 pt-3 z-40 w-full max-w-2xl mx-auto space-y-2">
              {showNetworkBanner && networkBanner && (
                <NetworkStatusBanner
                  state={networkBanner}
                  onRetry={() => clientRef.current?.reconnectNow()}
                  onEnableAudioOnly={() => setAudioOnlyEnabled(true)}
                  onDismiss={() => setWeakNetworkDismissed(true)}
                />
              )}
              {micIssue && (
                <MediaErrorBanner
                  kind="mic"
                  message={micIssue.message}
                  isPermissionDenied={micIssue.isPermissionDenied}
                  onRetry={() => {
                    void voiceRef.current?.initMicrophone(selectedDeviceId || undefined);
                  }}
                  onDismiss={() => setMicIssue(null)}
                />
              )}
              {camIssue && (
                <MediaErrorBanner
                  kind="camera"
                  message={camIssue.message}
                  isPermissionDenied={camIssue.isPermissionDenied}
                  onRetry={() => toggleCam()}
                  onDismiss={() => setCamIssue(null)}
                />
              )}
            </div>
          )}

          {(audioOnlyMode || room.policies.isLocked || (weakNetworkDismissed && localCameraStream && videoQuality !== 'high')) && (
            <div className="no-print absolute top-3 left-3 z-30 flex flex-wrap items-center gap-2">
              {room.policies.isLocked && (
                <span className="rounded-full border border-rose-400/50 bg-rose-500/18 backdrop-blur-md px-2.5 py-1 text-[11px] font-medium text-rose-950 shadow-sm inline-flex items-center gap-1">
                  <Lock className="h-3 w-3" />
                  Meeting locked
                </span>
              )}
              {audioOnlyMode ? (
                <button
                  type="button"
                  onClick={() => setAudioOnlyEnabled(false)}
                  className="rounded-full border border-amber-400/60 bg-amber-500/20 hover:bg-amber-500/30 backdrop-blur-md px-3 py-1 text-[11px] font-medium text-amber-950 shadow-sm transition"
                >
                  Audio-only mode · Turn video back on
                </button>
              ) : weakNetworkDismissed && localCameraStream && videoQuality !== 'high' ? (
                <button
                  type="button"
                  onClick={() => setWeakNetworkDismissed(false)}
                  className="rounded-full glass-subpanel px-2.5 py-1 text-[11px] font-medium text-slate-800 shadow-sm"
                >
                  Low bandwidth · Video {VIDEO_QUALITY_PROFILES[videoQuality].shortLabel}
                </button>
              ) : null}
            </div>
          )}
          {stageMode === 'users' && (
            <UsersStageGrid
              participants={activeParticipants}
              selfId={selfId}
              presenterId={room.presenter.presenterId}
              layout={viewLayout}
              pinnedUserId={pinnedUserId}
              cameraStreams={cameraStreams}
              onTogglePin={(uid) => setPinnedUserId((prev) => (prev === uid ? null : uid))}
            />
          )}

          {stageMode === 'screen' && (
            <div className="flex-1 min-h-0 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl glass-panel">
                <div className="text-xs font-semibold text-slate-900">
                  Screen share · {screenPresenterName}
                </div>
                <div className="flex items-center gap-2">
                  {localScreenStream && (
                    <button
                      type="button"
                      onClick={() => screenRef.current?.stopShare()}
                      className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <MonitorOff className="h-3.5 w-3.5" /> Stop sharing
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setStageMode('users')}
                    className="px-3 py-1 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900"
                  >
                    View all users
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 rounded-2xl glass-panel overflow-hidden flex items-center justify-center bg-slate-950/10 p-2">
                {displayedScreenStream ? (
                  <video
                    ref={screenVideoRef}
                    autoPlay
                    playsInline
                    muted
                    className="max-h-full max-w-full rounded-xl object-contain"
                  />
                ) : (
                  <LoadingCard
                    label="Waiting for presenter video stream..."
                    description="Connecting screen share feed"
                  />
                )}
              </div>
            </div>
          )}

          {stageMode === 'slides' && client && (
            <ErrorBoundary label="Slides editor">
              <SlideWorkspace
                client={client}
                roomCode={room.code}
                token={token}
                authToken={supabaseToken}
                selfId={selfId}
                canEdit={canEditSlides}
                isSlidesLocked={room.policies.slidesLocked}
                isPresenterOrHost={isPresenterOrHost}
                presenter={room.presenter}
                presenterName={presenterParticipant?.name || 'Host'}
                followPresenter={followPresenter}
                lockFreeRoam={room.policies.lockFreeRoam}
                onToggleFollow={setFollowPresenter}
                isSharingFile={Boolean(
                  room.presenter.isSharing &&
                    room.presenter.activeWorkspace === 'slides' &&
                    isSlidesController
                )}
                isController={isSlidesController}
                controllerName={slidesOtherControllerName || slidesController?.controllerName}
                commitVersion={room.presenter.slidesCommitVersion ?? 0}
                resolvedSignal={slidesResolvedSignal}
                undoCount={slidesUndoCount}
                canPropose={canProposeSlides}
                restrictedReason={getRestrictedReason('slides')}
                shareSettings={slidesShareSettings}
                participants={room.participants}
                pendingChanges={slidesPendingChanges}
                onShareWindow={(slideIndex) => handleShareCurrentFile('slides', slideIndex)}
                onStopShareWindow={() => handleStopShareCurrentFile('slides')}
                onUpdateShareSettings={(next) =>
                  clientRef.current?.sendUpdateShareSettings(next, 'slides')
                }
                onReviewChange={(changeId, decision, options) =>
                  clientRef.current?.sendReviewFileChange(changeId, decision, options)
                }
                onProposeChange={(summary, bytes, baseVersion) =>
                  clientRef.current?.sendProposeFileChange('slides', summary, bytes, baseVersion)
                }
                onUndoLastCommit={() => clientRef.current?.sendUndoLastCommit('slides')}
                laserCursors={laserCursors}
                activeFileTitle={activeSlidesFile?.title}
                onOpenFiles={() => {
                  setRightTab('files');
                  setDrawerOpen(true);
                }}
                canUseTools={canUseTools}
                onNotice={pushNotice}
              />
            </ErrorBoundary>
          )}

          {stageMode === 'doc' && client && (
            <ErrorBoundary label="Word editor">
              <WordWorkspace
                client={client}
                roomCode={room.code}
                token={token}
                authToken={supabaseToken}
                selfId={selfId}
                selfName={self.name}
                selfColor={self.color}
                canEdit={canEditDoc}
                canPropose={canProposeDoc}
                isController={isDocController}
                controllerName={docOtherControllerName || docController?.controllerName}
                commitVersion={room.presenter.docCommitVersion ?? 0}
                resolvedSignal={docResolvedSignal}
                undoCount={docUndoCount}
                isDocLocked={room.policies.docLocked}
                restrictedReason={getRestrictedReason('doc')}
                isSharingFile={Boolean(
                  room.presenter.isSharing &&
                    room.presenter.activeWorkspace === 'doc' &&
                    isDocController
                )}
                shareSettings={docShareSettings}
                participants={room.participants}
                pendingChanges={docPendingChanges}
                onShareWindow={() => handleShareCurrentFile('doc')}
                onStopShareWindow={() => handleStopShareCurrentFile('doc')}
                onUpdateShareSettings={(next) =>
                  clientRef.current?.sendUpdateShareSettings(next, 'doc')
                }
                onReviewChange={(changeId, decision, options) =>
                  clientRef.current?.sendReviewFileChange(changeId, decision, options)
                }
                onProposeChange={(summary, bytes, baseVersion) =>
                  clientRef.current?.sendProposeFileChange('doc', summary, bytes, baseVersion)
                }
                onUndoLastCommit={() => clientRef.current?.sendUndoLastCommit('doc')}
                activeFileTitle={activeDocFile?.title}
                onOpenFiles={() => {
                  setRightTab('files');
                  setDrawerOpen(true);
                }}
                canUseTools={canUseTools}
                onNotice={pushNotice}
              />
            </ErrorBoundary>
          )}

          {/* Live Reactions Overlay */}
          {reactions.length > 0 && (
            <div className="no-print pointer-events-none fixed bottom-24 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2">
              {reactions.map((rx) => (
                <div
                  key={rx.id}
                  className="vox-reaction-float rounded-full glass-panel px-3 py-1.5 flex items-center gap-1.5 text-sm shadow-lg"
                >
                  <span className="text-lg leading-none">{rx.emoji}</span>
                  <span className="text-[11px] font-medium text-slate-900">{rx.userName}</span>
                </div>
              ))}
            </div>
          )}

          {/* Live Captions & Speech Translation Strip */}
          {(captionsEnabled || translateEnabled) && (
            <div
              aria-label="Live captions"
              className="no-print mx-auto mb-2.5 px-4 w-full max-w-2xl z-20"
            >
              <div className="rounded-2xl glass-menu px-4 py-2.5 space-y-1">
                <div className="flex items-center justify-between text-[10px] font-medium text-slate-600">
                  <span>
                    {captionsEnabled ? 'Live captions' : 'Translator'} · {sourceLang}
                    {translateEnabled ? ` → ${targetLang.toUpperCase()}` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCaptionsEnabled(false);
                      setTranslateEnabled(false);
                    }}
                    className="hover:text-slate-950"
                  >
                    Hide
                  </button>
                </div>

                {captionLines.length === 0 && !interimCaption ? (
                  <p className="text-xs text-slate-600">
                    {speechSupported
                      ? 'Listening for speech (speak cleanly or send a line from Translator)...'
                      : 'Speech recognition unavailable in this browser. Use Translator input to broadcast a caption.'}
                  </p>
                ) : (
                  <div className="space-y-1">
                    {captionLines.slice(-2).map((line) => (
                      <div key={line.id} className="text-xs text-slate-900">
                        <span className="font-semibold">{line.userName}: </span>
                        <span>{line.translatedText || line.text}</span>
                        {line.translatedText && line.translatedText !== line.text && (
                          <span className="text-[11px] text-slate-600 ml-2">({line.text})</span>
                        )}
                      </div>
                    ))}
                    {interimCaption && (
                      <div className="text-xs italic text-slate-700">
                        {self.name}: {interimCaption}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Compact Floating Camera Strip while collaborating on Word / PPT / Screen */}
          {stageMode !== 'users' && activeCameraTiles.length > 0 && !isPipOpen && (
            <div
              aria-label="Active cameras"
              className={`no-print fixed bottom-20 z-30 flex items-center gap-2 overflow-x-auto no-scrollbar transition-all ${
                drawerOpen
                  ? 'right-[21rem] max-w-[calc(100vw-22rem)]'
                  : 'right-4 max-w-[calc(100vw-2rem)]'
              }`}
            >
              {activeCameraTiles.slice(0, 4).map((p) => {
                const stream = cameraStreams[p.id];
                if (!stream) return null;
                return (
                  <div
                    key={p.id}
                    className="relative w-32 sm:w-36 aspect-video rounded-xl overflow-hidden border border-white/50 shadow-lg bg-slate-900 shrink-0"
                  >
                    <LiveVideoElement
                      stream={stream}
                      mirror={p.id === selfId}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute bottom-1 left-1.5 right-1.5 flex items-center justify-between text-[10px] text-white font-medium drop-shadow">
                      <span className="truncate bg-slate-950/55 px-1.5 py-0.5 rounded">
                        {p.name}
                        {p.id === selfId ? ' (You)' : ''}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Picture-in-Picture Floating Mini Card */}
          {isPipOpen && (
            <aside
              aria-label="Picture-in-picture window"
              className={`no-print fixed bottom-20 z-40 w-64 rounded-2xl glass-panel p-3 space-y-2.5 shadow-xl transition-all ${
                drawerOpen ? 'right-[21rem]' : 'right-4'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-800">
                  Picture-in-Picture
                </span>
                <button
                  type="button"
                  onClick={() => setIsPipOpen(false)}
                  aria-label="Close picture-in-picture"
                  className="h-6 w-6 rounded-md glass-btn-secondary flex items-center justify-center text-slate-700"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
              {cameraStreams[pipFeaturedParticipant.id] && (
                <div className="w-full aspect-video rounded-xl overflow-hidden border border-white/40 bg-slate-900">
                  <LiveVideoElement
                    stream={cameraStreams[pipFeaturedParticipant.id]}
                    mirror={pipFeaturedParticipant.id === selfId}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
              <div className="rounded-xl glass-subpanel p-3 flex items-center gap-3">
                <div
                  className="h-10 w-10 rounded-full flex items-center justify-center text-xs font-semibold text-white shrink-0"
                  style={{ backgroundColor: pipFeaturedParticipant.color || '#7c5dfa' }}
                >
                  {pipFeaturedParticipant.name.slice(0, 2).toUpperCase()}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-slate-900 truncate">
                    {pipFeaturedParticipant.name}
                  </div>
                  <div className="text-[10px] text-slate-600">
                    {pipFeaturedParticipant.isMuted ? 'Muted' : 'Speaking'} · {formattedTime}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={toggleMic}
                  className="h-7 w-7 rounded-lg glass-btn-secondary flex items-center justify-center text-slate-800"
                  title="Toggle mute"
                >
                  {micMuted ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                </button>
              </div>
            </aside>
          )}
        </section>

        {/* Right Slide-Over Panel (Opened via People / Chat / Files / Host buttons) */}
        {drawerOpen && (
          <aside className="no-print w-80 border-l glass-bar flex flex-col min-h-0 shrink-0">
            <div className="flex items-center border-b border-white/30">
              <div className={`grid flex-1 ${isController ? 'grid-cols-4' : 'grid-cols-3'}`}>
                <button
                  type="button"
                  onClick={() => setRightTab('files')}
                  className={`py-2.5 text-[11px] font-medium flex items-center justify-center gap-1 border-b-2 transition ${
                    rightTab === 'files'
                      ? 'border-[#7c5dfa] text-slate-950 bg-white/20'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  Files ({meetingFiles.length})
                </button>

                <button
                  type="button"
                  onClick={() => setRightTab('participants')}
                  className={`py-2.5 text-[11px] font-medium flex items-center justify-center gap-1 border-b-2 transition ${
                    rightTab === 'participants'
                      ? 'border-[#7c5dfa] text-slate-950 bg-white/20'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  {activeParticipants.length}
                </button>

                <button
                  type="button"
                  onClick={() => setRightTab('chat')}
                  className={`py-2.5 text-[11px] font-medium flex items-center justify-center gap-1 border-b-2 transition ${
                    rightTab === 'chat'
                      ? 'border-[#7c5dfa] text-slate-950 bg-white/20'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <MessageSquare className="h-3.5 w-3.5" />
                  {room.chat.length}
                </button>

                {isController && (
                  <button
                    type="button"
                    onClick={() => setRightTab('host')}
                    className={`py-2.5 text-[11px] font-medium flex items-center justify-center gap-1 border-b-2 transition ${
                      rightTab === 'host'
                        ? 'border-[#7c5dfa] text-slate-950 bg-white/20'
                        : 'border-transparent text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Shield className="h-3.5 w-3.5" />
                    {pendingCount > 0 && (
                      <span className="px-1 rounded-full text-[9px] glass-btn-primary text-white font-semibold">
                        {pendingCount}
                      </span>
                    )}
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close side panel"
                className="px-2.5 py-2.5 text-slate-600 hover:text-slate-950"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0">
              {client && rightTab === 'files' && (
                <MeetingFilesPanel
                  files={meetingFiles}
                  presenter={room.presenter}
                  self={self}
                  canUseTools={canUseTools}
                  isGuest={isGuest}
                  docLocked={room.policies.docLocked}
                  slidesLocked={room.policies.slidesLocked}
                  pendingChanges={allPendingChanges}
                  importingWorkspace={importingFileWs}
                  onCreateFile={(ws, title) => client.createMeetingFile(ws, title)}
                  onOpenFile={(fileId) => client.openMeetingFile(fileId)}
                  onRenameFile={(fileId, title) => client.renameMeetingFile(fileId, title)}
                  onDeleteFile={(fileId) => client.deleteMeetingFile(fileId)}
                  onImportFile={(ws, file) => void handleImportFileFromPanel(ws, file)}
                />
              )}
              {client && rightTab === 'participants' && (
                <ParticipantsPanel
                  client={client}
                  room={room}
                  self={self}
                  onAddPeople={isController ? () => setAddOthersOpen(true) : undefined}
                />
              )}
              {client && rightTab === 'chat' && (
                <ChatPanel client={client} messages={room.chat} self={self} />
              )}
              {client && isController && rightTab === 'host' && (
                <HostControllerPanel client={client} room={room} self={self} />
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Bottom Meeting Controls Bar */}
      <div className="relative z-20">
        <MeetingBottomBar
          formattedTime={formattedTime}
          micMuted={micMuted}
          camOn={Boolean(localCameraStream)}
          audioOnly={audioOnlyMode}
          videoQuality={videoQuality}
          canSpeak={canSpeak}
          canUseTools={canUseTools}
          pttActive={pttActive}
          handRaised={self.handRaised}
          stageMode={stageMode}
          isScreenSharing={Boolean(localScreenStream)}
          captionsEnabled={captionsEnabled}
          translateEnabled={translateEnabled}
          speakTranslation={speakTranslation}
          sourceLang={sourceLang}
          targetLang={targetLang}
          speechSupported={speechSupported}
          isFullscreen={isFullscreen}
          isPipOpen={isPipOpen}
          rightTab={rightTab}
          drawerOpen={drawerOpen}
          participantCount={activeParticipants.length}
          chatCount={room.chat.length}
          filesCount={meetingFiles.length}
          pendingCount={pendingCount}
          isController={isController}
          onToggleMic={toggleMic}
          onToggleCam={toggleCam}
          onToggleAudioOnly={() => setAudioOnlyEnabled(!audioOnlyMode)}
          onToggleHand={toggleHand}
          onSendReaction={(emoji) => clientRef.current?.sendReaction(emoji)}
          onSelectStageTool={switchStageTool}
          onToggleScreenShare={() => void handleToggleScreenShare()}
          onToggleCaptions={() => setCaptionsEnabled((v) => !v)}
          onToggleTranslate={() => setTranslateEnabled((v) => !v)}
          onToggleSpeakTranslation={() => setSpeakTranslation((v) => !v)}
          onChangeSourceLang={setSourceLang}
          onChangeTargetLang={setTargetLang}
          onSubmitManualCaption={(text) => {
            setCaptionsEnabled(true);
            clientRef.current?.sendCaptionLine(text, sourceLang);
          }}
          onMoreAction={(action) => void handleMoreAction(action)}
          onToggleDrawerTab={handleToggleDrawerTab}
          onLeaveRoom={handleLeaveRoom}
        />
      </div>

      {/* Modals for Three-Dots Menu Items */}
      <MeetingModals
        openModal={activeModal}
        onClose={() => setActiveModal(null)}
        viewLayout={viewLayout}
        onChangeViewLayout={(layout) => {
          setViewLayout(layout);
          pushNotice('info', `View changed to ${layout}.`);
        }}
        bgEffect={bgEffect}
        onChangeBgEffect={(effect) => {
          setBgEffect(effect);
          pushNotice('info', `Background updated.`);
        }}
        participants={activeParticipants}
        connStatus={connStatus}
        micMode={micMode}
        camOn={Boolean(localCameraStream)}
        audioOnly={audioOnlyMode}
        videoQuality={videoQuality}
        onToggleAudioOnly={setAudioOnlyEnabled}
        formattedTime={formattedTime}
        audioDevices={audioDevices}
        selectedDeviceId={selectedDeviceId}
        onSelectAudioDevice={(deviceId) => {
          setSelectedDeviceId(deviceId);
          void voiceRef.current?.initMicrophone(deviceId || undefined);
        }}
        cameraDevices={cameraDevices}
        selectedCameraId={selectedCameraId}
        onSelectCameraDevice={(deviceId) => {
          setSelectedCameraId(deviceId);
          saveAudioPreferences({ defaultCameraDeviceId: deviceId });
          if (cameraRef.current?.isActive()) {
            const peerIds = roomRef.current.participants
              .filter((p) => p.online && p.id !== selfId)
              .map((p) => p.id);
            void cameraRef.current.switchDevice(deviceId, peerIds).catch((err) => {
              const detail = describeCameraError(err);
              setCamIssue({
                message: detail.message,
                isPermissionDenied: detail.isPermissionDenied,
              });
            });
          }
        }}
        onReportProblemSubmitted={() => pushNotice('info', 'Problem report submitted. Thank you.')}
        onReportAbuseSubmitted={(targetName, reason) => {
          clientRef.current?.sendReportAbuse(targetName, reason);
        }}
        onSettingsSaved={() => pushNotice('info', 'Meeting settings saved.')}
      />

      {/* Notices */}
      {notices.length > 0 && (
        <div
          className={`no-print fixed top-4 z-50 space-y-1.5 w-full max-w-sm px-4 pointer-events-none transition-all ${
            drawerOpen ? 'right-[21rem]' : 'right-0'
          }`}
        >
          {notices.map((n) => (
            <div
              key={n.id}
              className="pointer-events-auto rounded-xl glass-menu px-3.5 py-2 text-xs font-medium text-slate-900 flex items-center justify-between gap-2"
            >
              <span>{n.message}</span>
              <button
                type="button"
                onClick={() => setNotices((prev) => prev.filter((x) => x.id !== n.id))}
                className="text-slate-600 hover:text-slate-950 transition"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Ended / Kicked Overlay */}
      {(kickedReason || room.status === 'ENDED') && (
        <div className="fixed inset-0 z-50 bg-slate-950/20 backdrop-blur-md flex items-center justify-center p-6">
          <div className="max-w-sm w-full rounded-2xl glass-panel p-6 text-center space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              {kickedReason ? 'Disconnected' : 'Meeting ended'}
            </h2>
            <p className="text-xs text-slate-600">
              {kickedReason || 'Session finalized. Download the updated files below.'}
            </p>

            {!kickedReason && (
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleEndedExport('docx')}
                  className="py-2 rounded-lg glass-btn-secondary disabled:opacity-55 text-xs font-medium text-slate-900 flex items-center justify-center gap-1.5 transition"
                >
                  {exportingFormat === 'docx' ? (
                    <LoadingSpinner className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  .docx
                </button>
                <button
                  type="button"
                  disabled={exportingFormat !== null}
                  onClick={() => void handleEndedExport('pptx')}
                  className="py-2 rounded-lg glass-btn-secondary disabled:opacity-55 text-xs font-medium text-slate-900 flex items-center justify-center gap-1.5 transition"
                >
                  {exportingFormat === 'pptx' ? (
                    <LoadingSpinner className="h-3.5 w-3.5" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  .pptx
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onLeaveRoom}
              className="w-full py-2 rounded-lg glass-btn-primary text-white text-xs font-medium transition"
            >
              Back to meetings
            </button>
          </div>
        </div>
      )}

      {isController && (
        <AddPeopleDialog
          open={addOthersOpen}
          onOpenChange={setAddOthersOpen}
          roomCode={room.code}
          meetingTitle={room.title}
          meetingUrl={`${window.location.origin}/room/${encodeURIComponent(room.code)}`}
          hostEmail={
            self.email ||
            room.participants.find((p) => p.role === 'HOST')?.email ||
            ''
          }
        />
      )}
    </div>
  );
}
