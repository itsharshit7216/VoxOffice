import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Headphones,
  Mic,
  MicOff,
  Pencil,
  Shield,
  UserPlus,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LoadingSpinner } from '@/components/ui/empty-state';
import { LoaderOne } from '@/components/ui/loader';
import { AddPeopleDialog } from '@/components/meeting/AddPeopleDialog';
import { MicErrorBanner } from '@/components/meeting/MicErrorBanner';
import {
  getNetworkBannerState,
  MediaErrorBanner,
  NetworkStatusBanner,
} from '@/components/meeting/StatusBanners';
import { updateProfilePreferences, updateRoomPreJoin } from '@/services/api';
import { getAudioPreferences, saveAudioPreferences } from '@/services/audioPrefs';
import {
  acquireCameraStream,
  describeCameraError,
  listCameraDevices,
  selectQualityTier,
  type VideoQualityTier,
} from '@/services/cameraManager';
import {
  acquireMicrophoneStream,
  describeMicrophoneError,
  listAudioDevices,
  type MicPermissionState,
} from '@/services/micCapture';
import type { RoomSnapshot } from '@/types';

interface DeviceOption {
  deviceId: string;
  label: string;
}

export interface PreJoinPageProps {
  room: RoomSnapshot;
  participantId: string;
  roomToken: string;
  userEmail: string;
  userName: string;
  isGuest?: boolean;
  onRoomUpdated: (room: RoomSnapshot) => void;
  onDisplayNameUpdated: (nextName: string) => void;
  onJoinNow: () => void;
  onCancel: () => void;
}

async function playSpeakerTestTone(speakerDeviceId: string): Promise<void> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  const dest = ctx.createMediaStreamDestination();
  const now = ctx.currentTime;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(523.25, now); // C5
  osc.frequency.setValueAtTime(659.25, now + 0.18); // E5

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(0.18, now + 0.04);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

  osc.connect(gain);
  gain.connect(dest);
  // Route through an HTMLAudioElement when setSinkId is available so selected headphones are used
  const audioEl = new Audio();
  audioEl.srcObject = dest.stream;
  const sinkAudio = audioEl as HTMLAudioElement & {
    setSinkId?: (id: string) => Promise<void>;
  };

  let routedViaElement = false;
  if (typeof sinkAudio.setSinkId === 'function' && speakerDeviceId) {
    try {
      await sinkAudio.setSinkId(speakerDeviceId);
      routedViaElement = true;
    } catch {
      routedViaElement = false;
    }
  }

  if (!routedViaElement) {
    gain.connect(ctx.destination);
  } else {
    try {
      await audioEl.play();
    } catch {
      gain.connect(ctx.destination);
    }
  }

  osc.start(now);
  osc.stop(now + 0.58);

  await new Promise<void>((resolve) => {
    window.setTimeout(() => {
      audioEl.pause();
      audioEl.srcObject = null;
      void ctx.close().catch(() => {});
      resolve();
    }, 620);
  });
}

export function PreJoinPage({
  room,
  participantId,
  roomToken,
  userEmail,
  userName,
  isGuest = false,
  onRoomUpdated,
  onDisplayNameUpdated,
  onJoinNow,
  onCancel,
}: PreJoinPageProps) {
  const initialPrefs = getAudioPreferences();
  const selfParticipant = room.participants.find((p) => p.id === participantId);
  const isHost =
    room.hostId === participantId ||
    selfParticipant?.role === 'HOST' ||
    selfParticipant?.role === 'CO_HOST';

  const initialName =
    selfParticipant?.name || userName || userEmail.split('@')[0] || 'Participant';

  const [meetingTitle, setMeetingTitle] = useState(room.title);
  const [savingTitle, setSavingTitle] = useState(false);
  const [titleSaved, setTitleSaved] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);

  const [displayName, setDisplayName] = useState(initialName);
  const [editingJoinedAs, setEditingJoinedAs] = useState(false);
  const [draftDisplayName, setDraftDisplayName] = useState(initialName);
  const [savingJoinedAs, setSavingJoinedAs] = useState(false);
  const [joinedAsError, setJoinedAsError] = useState<string | null>(null);

  const [micEnabled, setMicEnabled] = useState(!initialPrefs.joinMuted);
  const [camEnabled, setCamEnabled] = useState(!initialPrefs.joinCameraOff);
  const [soundEnabled, setSoundEnabled] = useState(initialPrefs.soundEnabled);
  const [micPermission, setMicPermission] = useState<MicPermissionState>('unknown');
  const [camPermission, setCamPermission] = useState<MicPermissionState>('unknown');
  const [micDevices, setMicDevices] = useState<DeviceOption[]>([]);
  const [speakerDevices, setSpeakerDevices] = useState<DeviceOption[]>([]);
  const [cameraDevices, setCameraDevices] = useState<DeviceOption[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [selectedMicId, setSelectedMicId] = useState(initialPrefs.defaultMicDeviceId);
  const [selectedSpeakerId, setSelectedSpeakerId] = useState(
    initialPrefs.defaultSpeakerDeviceId
  );
  const [selectedCameraId, setSelectedCameraId] = useState(initialPrefs.defaultCameraDeviceId);

  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState<string | null>(null);
  const [micPermissionDenied, setMicPermissionDenied] = useState(false);
  const [camError, setCamError] = useState<string | null>(null);
  const [camPermissionDenied, setCamPermissionDenied] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [networkQuality, setNetworkQuality] = useState<{
    tier: VideoQualityTier;
    reason: string | null;
  }>({ tier: 'high', reason: null });
  const [weakBannerDismissed, setWeakBannerDismissed] = useState(false);
  const [testingSound, setTestingSound] = useState(false);
  const [soundStatus, setSoundStatus] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [addOthersOpen, setAddOthersOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const meetingUrl = `${window.location.origin}/room/${room.code}`;

  const stopCamPreview = useCallback(() => {
    if (camStreamRef.current) {
      camStreamRef.current.getTracks().forEach((t) => t.stop());
      camStreamRef.current = null;
    }
    if (camVideoRef.current) {
      camVideoRef.current.srcObject = null;
    }
  }, []);

  const stopMicPreview = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const [{ inputs, outputs }, cams] = await Promise.all([
        listAudioDevices(),
        listCameraDevices(),
      ]);
      setMicDevices(inputs);
      setSpeakerDevices(outputs);
      setCameraDevices(cams);
    } finally {
      setLoadingDevices(false);
    }
  }, []);

  const startCamPreview = useCallback(
    async (deviceId: string) => {
      stopCamPreview();
      setCamError(null);
      setCamPermissionDenied(false);
      try {
        const { stream, usedFallbackDefault } = await acquireCameraStream(deviceId);
        if (usedFallbackDefault) {
          setSelectedCameraId('');
          saveAudioPreferences({ defaultCameraDeviceId: '' });
        }
        camStreamRef.current = stream;
        if (camVideoRef.current) {
          camVideoRef.current.srcObject = stream;
        }
        setCamPermission('granted');
        await refreshDevices();
      } catch (err) {
        const detail = describeCameraError(err);
        if (detail.isPermissionDenied) {
          setCamPermission('denied');
        }
        setCamPermissionDenied(detail.isPermissionDenied);
        setCamEnabled(false);
        setCamError(detail.message);
      }
    },
    [refreshDevices, stopCamPreview]
  );

  const startMicPreview = useCallback(
    async (deviceId: string) => {
      stopMicPreview();
      setMicError(null);
      setMicPermissionDenied(false);

      try {
        const { stream, usedFallbackDefault } = await acquireMicrophoneStream(deviceId);
        if (usedFallbackDefault) {
          setSelectedMicId('');
          saveAudioPreferences({ defaultMicDeviceId: '' });
        }
        streamRef.current = stream;
        setMicPermission('granted');
        await refreshDevices();

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new AudioCtx();
        audioCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);

        const bins = new Uint8Array(analyser.frequencyBinCount);
        timerRef.current = window.setInterval(() => {
          analyser.getByteFrequencyData(bins);
          let sum = 0;
          for (let i = 0; i < bins.length; i += 1) sum += bins[i];
          setMicLevel(Math.min(100, Math.round((sum / bins.length / 75) * 100)));
        }, 70);
      } catch (err) {
        const detail = describeMicrophoneError(err);
        if (detail.isPermissionDenied) {
          setMicPermission('denied');
        }
        setMicPermissionDenied(detail.isPermissionDenied);
        setMicEnabled(false);
        setMicError(detail.message);
      }
    },
    [refreshDevices, stopMicPreview]
  );

  useEffect(() => {
    void refreshDevices();

    let permStatus: PermissionStatus | null = null;
    let camPermStatus: PermissionStatus | null = null;
    if (navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: 'microphone' as PermissionName })
        .then((res) => {
          permStatus = res;
          setMicPermission(res.state as MicPermissionState);
          res.onchange = () => {
            setMicPermission(res.state as MicPermissionState);
          };
        })
        .catch(() => {});
      void navigator.permissions
        .query({ name: 'camera' as PermissionName })
        .then((res) => {
          camPermStatus = res;
          setCamPermission(res.state as MicPermissionState);
          res.onchange = () => {
            setCamPermission(res.state as MicPermissionState);
          };
        })
        .catch(() => {});
    }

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
      const next = selectQualityTier({
        effectiveType: netConn.effectiveType ?? null,
        downlinkMbps: typeof netConn.downlink === 'number' ? netConn.downlink : null,
        rttMs: typeof netConn.rtt === 'number' ? netConn.rtt : null,
        saveData: Boolean(netConn.saveData),
      });
      setNetworkQuality((prev) => {
        if (prev.tier !== next.tier || prev.reason !== next.reason) {
          setWeakBannerDismissed(false);
        }
        return next;
      });
    };
    syncNetwork();
    netConn?.addEventListener?.('change', syncNetwork);

    return () => {
      if (permStatus) permStatus.onchange = null;
      if (camPermStatus) camPermStatus.onchange = null;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      netConn?.removeEventListener?.('change', syncNetwork);
      stopMicPreview();
      stopCamPreview();
    };
  }, [refreshDevices, stopMicPreview, stopCamPreview]);

  useEffect(() => {
    if (micEnabled) {
      void startMicPreview(selectedMicId);
    } else {
      stopMicPreview();
    }
  }, [micEnabled, selectedMicId, startMicPreview, stopMicPreview]);

  useEffect(() => {
    if (camEnabled) {
      void startCamPreview(selectedCameraId);
    } else {
      stopCamPreview();
    }
  }, [camEnabled, selectedCameraId, startCamPreview, stopCamPreview]);

  const handleRequestMicPermission = async () => {
    setMicEnabled(true);
    await startMicPreview(selectedMicId);
  };

  const handleRequestCamPermission = async () => {
    setCamEnabled(true);
    await startCamPreview(selectedCameraId);
  };

  const handleTestSound = async () => {
    if (!soundEnabled) {
      setSoundStatus('Enable headphones / speaker audio first to hear the test sound.');
      return;
    }
    setTestingSound(true);
    setSoundStatus('Playing test chime...');
    try {
      await playSpeakerTestTone(selectedSpeakerId);
      setSoundStatus('Sound test finished.');
    } catch {
      setSoundStatus('Browser blocked audio output test.');
    } finally {
      setTestingSound(false);
    }
  };

  const handleCopyLink = () => {
    void navigator.clipboard?.writeText(meetingUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 1800);
  };

  const persistMeetingTitle = async (candidateTitle: string): Promise<string | null> => {
    const clean = candidateTitle.trim();
    if (!clean) {
      setTitleError('Meeting name cannot be empty.');
      return null;
    }
    setTitleError(null);
    if (clean === room.title) return clean;
    setSavingTitle(true);
    try {
      const updated = await updateRoomPreJoin(room.code, roomToken, { title: clean });
      onRoomUpdated(updated.room);
      setMeetingTitle(updated.room.title);
      setTitleSaved(true);
      window.setTimeout(() => setTitleSaved(false), 1800);
      return updated.room.title;
    } catch (err) {
      setTitleError(err instanceof Error ? err.message : 'Could not rename meeting');
      return null;
    } finally {
      setSavingTitle(false);
    }
  };

  const persistJoinedAsName = async (candidateName: string): Promise<string | null> => {
    const clean = candidateName.trim();
    if (!clean) {
      setJoinedAsError('Display name cannot be empty.');
      return null;
    }
    setJoinedAsError(null);
    setSavingJoinedAs(true);
    try {
      if (!isGuest) {
        await updateProfilePreferences({ displayName: clean }).catch(() => null);
      }
      const updated = await updateRoomPreJoin(
        room.code,
        roomToken,
        { displayName: clean },
        isGuest
      );
      onRoomUpdated(updated.room);
      onDisplayNameUpdated(clean);
      setDisplayName(clean);
      setDraftDisplayName(clean);
      setEditingJoinedAs(false);
      return clean;
    } catch (err) {
      setJoinedAsError(err instanceof Error ? err.message : 'Could not update display name');
      return null;
    } finally {
      setSavingJoinedAs(false);
    }
  };

  const handleJoinNow = async () => {
    const pendingName = (editingJoinedAs ? draftDisplayName : displayName).trim();
    const pendingTitle = meetingTitle.trim();

    if (editingJoinedAs && !pendingName) {
      setJoinedAsError('Display name cannot be empty.');
      return;
    }
    if (isHost && !pendingTitle) {
      setTitleError('Meeting name cannot be empty.');
      return;
    }

    setSubmitting(true);
    stopMicPreview();
    stopCamPreview();

    const prefs = {
      defaultMicDeviceId: selectedMicId,
      defaultSpeakerDeviceId: selectedSpeakerId,
      defaultCameraDeviceId: selectedCameraId,
      joinMuted: !micEnabled,
      joinCameraOff: !camEnabled,
      soundEnabled,
      pushToTalk: initialPrefs.pushToTalk,
    };
    saveAudioPreferences(prefs);

    if (!isGuest) {
      try {
        await updateProfilePreferences({
          displayName: pendingName || undefined,
          defaultMicDeviceId: selectedMicId,
          joinMuted: !micEnabled,
        });
        if (pendingName && pendingName !== displayName) {
          onDisplayNameUpdated(pendingName);
        }
      } catch {
        // Keep local audio preferences even if offline
      }
    }

    const preJoinPatch: { displayName?: string; title?: string } = {};
    if (pendingName && pendingName !== (selfParticipant?.name || displayName)) {
      preJoinPatch.displayName = pendingName;
    }
    if (!isGuest && isHost && pendingTitle && pendingTitle !== room.title) {
      preJoinPatch.title = pendingTitle;
    }

    if (Object.keys(preJoinPatch).length > 0) {
      try {
        const res = await updateRoomPreJoin(room.code, roomToken, preJoinPatch, isGuest);
        onRoomUpdated(res.room);
        if (preJoinPatch.displayName) {
          onDisplayNameUpdated(preJoinPatch.displayName);
        }
      } catch {
        // Proceed with local session fallback if offline
      }
    }

    setSubmitting(false);
    onJoinNow();
  };

  const handleCancel = () => {
    stopMicPreview();
    stopCamPreview();
    onCancel();
  };

  const micPermissionLabel =
    micPermission === 'granted'
      ? 'Enabled'
      : micPermission === 'denied'
        ? 'Blocked'
        : micPermission === 'prompt'
          ? 'Ask on enable'
          : 'Not checked';

  const networkBanner = getNetworkBannerState({
    isOnline,
    videoQuality: networkQuality.tier,
    weakReason: networkQuality.reason,
    hasLocalCamera: camEnabled,
  });

  if (submitting) {
    return (
      <div
        className="flex-1 flex items-center justify-center p-6"
        role="status"
        aria-label="Joining meeting"
      >
        <LoaderOne aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="flex-1 flex items-center justify-center min-w-0 bg-transparent p-6 overflow-y-auto">
      <div className="w-full max-w-4xl space-y-4">
        {networkBanner && (networkBanner.kind !== 'weak' || !weakBannerDismissed) && (
          <NetworkStatusBanner
            state={networkBanner}
            onDismiss={() => setWeakBannerDismissed(true)}
          />
        )}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          {/* Left: Audio, Microphone & Headphone Permission Setup */}
          <section className="lg:col-span-7 rounded-2xl glass-panel p-6 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h1 className="text-sm font-semibold text-slate-900">Audio, Video &amp; Device Check</h1>
                  <p className="text-xs text-slate-600 mt-0.5">{meetingTitle.trim() || room.title}</p>
                </div>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                    micPermission === 'granted'
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 backdrop-blur-md'
                      : micPermission === 'denied'
                        ? 'border-rose-500/40 bg-rose-500/15 text-rose-700 backdrop-blur-md'
                        : 'glass-subpanel text-slate-700'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      micPermission === 'granted'
                        ? 'bg-emerald-500'
                        : micPermission === 'denied'
                          ? 'bg-rose-500'
                          : 'bg-slate-500'
                    }`}
                  />
                  Mic permission: {micPermissionLabel}
                </span>
              </div>

              {/* Voice & Video Check Stage */}
              <div className="rounded-xl glass-subpanel p-5 flex flex-col items-center justify-center gap-4 min-h-[210px] relative overflow-hidden">
                {camEnabled ? (
                  <div className="relative w-full max-w-sm aspect-video rounded-xl overflow-hidden bg-slate-900/80 border border-white/40 shadow-md">
                    <video
                      ref={camVideoRef}
                      autoPlay
                      playsInline
                      muted
                      className="w-full h-full object-cover -scale-x-100"
                    />
                  </div>
                ) : (
                  <div
                    className={`h-16 w-16 rounded-full border flex items-center justify-center text-lg font-semibold transition-all ${
                      micEnabled && micLevel > 8
                        ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-900 shadow-[0_0_0_4px_rgba(16,185,129,0.16)]'
                        : 'glass-panel text-slate-900'
                    }`}
                  >
                    {((editingJoinedAs ? draftDisplayName : displayName).trim()[0] || userEmail[0] || 'V').toUpperCase()}
                  </div>
                )}

                {/* Live mic level bar */}
                <div className="w-full max-w-xs space-y-1.5">
                  <div className="h-1.5 w-full rounded-full glass-input overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-75"
                      style={{ width: `${micEnabled ? micLevel : 0}%` }}
                    />
                  </div>
                  <div className="text-center text-[11px] text-slate-600">
                    {micEnabled
                      ? micLevel > 8
                        ? 'Microphone picking up audio'
                        : 'Speak to test microphone input'
                      : 'Microphone is muted before joining'}
                  </div>
                </div>

                {/* Quick Enable/Disable Pills */}
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    aria-pressed={micEnabled}
                    onClick={() => {
                      if (!micEnabled && micPermission !== 'granted') {
                        void handleRequestMicPermission();
                      } else {
                        setMicEnabled((prev) => !prev);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      micEnabled
                        ? 'glass-btn-secondary text-slate-900'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-800 hover:bg-rose-500/25 backdrop-blur-md'
                    }`}
                  >
                    {micEnabled ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
                    <span>Mic: {micEnabled ? 'On' : 'Off'}</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={camEnabled}
                    onClick={() => setCamEnabled((prev) => !prev)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      camEnabled
                        ? 'bg-emerald-600/90 border-emerald-400/60 text-white'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-800 hover:bg-rose-500/25 backdrop-blur-md'
                    }`}
                  >
                    {camEnabled ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5" />}
                    <span>Camera: {camEnabled ? 'On' : 'Off'}</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={soundEnabled}
                    onClick={() => {
                      setSoundEnabled((prev) => !prev);
                      setSoundStatus(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      soundEnabled
                        ? 'glass-btn-secondary text-slate-900'
                        : 'border-amber-500/40 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 backdrop-blur-md'
                    }`}
                  >
                    {soundEnabled ? (
                      <Headphones className="h-3.5 w-3.5" />
                    ) : (
                      <VolumeX className="h-3.5 w-3.5" />
                    )}
                    <span>Audio: {soundEnabled ? 'On' : 'Off'}</span>
                  </button>
                </div>
              </div>

              {(micError || micPermission === 'denied') && (
                <MicErrorBanner
                  message={
                    micError ||
                    'Microphone access is blocked in your browser permissions. Allow it to speak in this meeting.'
                  }
                  isPermissionDenied={micPermissionDenied || micPermission === 'denied'}
                  onRetry={() => void handleRequestMicPermission()}
                />
              )}
              {(camError || camPermission === 'denied') && (
                <MediaErrorBanner
                  kind="camera"
                  message={
                    camError ||
                    'Camera access is blocked in your browser permissions. Allow it to share your video in this meeting.'
                  }
                  isPermissionDenied={camPermissionDenied || camPermission === 'denied'}
                  onRetry={() => void handleRequestCamPermission()}
                />
              )}

              {/* Device selectors & Test sound button */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="prejoin-mic-select" className="block text-[11px] font-medium text-slate-700">
                    Microphone input
                  </label>
                  <select
                    id="prejoin-mic-select"
                    value={selectedMicId}
                    disabled={loadingDevices}
                    onChange={(e) => setSelectedMicId(e.target.value)}
                    className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 disabled:opacity-60 transition"
                  >
                    <option value="">
                      {loadingDevices ? 'Detecting microphones...' : 'System default'}
                    </option>
                    {micDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="prejoin-speaker-select" className="block text-[11px] font-medium text-slate-700">
                    Headphones / Speaker output
                  </label>
                  <select
                    id="prejoin-speaker-select"
                    value={selectedSpeakerId}
                    disabled={loadingDevices}
                    onChange={(e) => setSelectedSpeakerId(e.target.value)}
                    className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 disabled:opacity-60 transition"
                  >
                    <option value="">
                      {loadingDevices ? 'Detecting speakers...' : 'System default'}
                    </option>
                    {speakerDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="prejoin-cam-select" className="block text-[11px] font-medium text-slate-700">
                    Camera
                  </label>
                  <select
                    id="prejoin-cam-select"
                    value={selectedCameraId}
                    disabled={loadingDevices}
                    onChange={(e) => setSelectedCameraId(e.target.value)}
                    className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 disabled:opacity-60 transition"
                  >
                    <option value="">
                      {loadingDevices ? 'Detecting cameras...' : 'System default'}
                    </option>
                    {cameraDevices.map((d) => (
                      <option key={d.deviceId} value={d.deviceId}>
                        {d.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/30">
              <button
                type="button"
                disabled={testingSound}
                onClick={() => void handleTestSound()}
                className="inline-flex items-center gap-2 rounded-lg glass-btn-secondary disabled:opacity-55 px-3.5 py-2 text-xs font-medium text-slate-900 transition"
              >
                {testingSound ? (
                  <LoadingSpinner className="h-3.5 w-3.5 text-slate-700" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5 text-slate-700" />
                )}
                <span>{testingSound ? 'Playing sound...' : 'Test sound'}</span>
              </button>
              <span className="text-[11px] text-slate-600">
                {soundStatus || 'Click Test sound to verify your headphones or speakers'}
              </span>
            </div>
          </section>

          {/* Right: "Your meeting's ready" card */}
          <section className="lg:col-span-5 rounded-2xl glass-panel p-6 flex flex-col justify-between gap-5">
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-lg font-medium text-slate-900">Your meeting&apos;s ready</h2>
                <button
                  type="button"
                  onClick={handleCancel}
                  aria-label="Cancel and return"
                  className="p-1.5 rounded-lg text-slate-600 hover:text-slate-950 hover:bg-white/25 transition"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {isHost && (
                <div className="rounded-xl glass-subpanel p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="prejoin-meeting-title"
                      className="text-[11px] font-medium text-slate-700"
                    >
                      Meeting name
                    </label>
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-[#7c5dfa]/15 text-violet-900">
                      Host
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      id="prejoin-meeting-title"
                      type="text"
                      maxLength={120}
                      value={meetingTitle}
                      onChange={(e) => {
                        setMeetingTitle(e.target.value);
                        setTitleError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void persistMeetingTitle(meetingTitle);
                        }
                      }}
                      placeholder="Name your meeting"
                      className="flex-1 min-w-0 rounded-lg glass-input px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-500"
                    />
                    {meetingTitle.trim() !== room.title && (
                      <button
                        type="button"
                        disabled={savingTitle}
                        onClick={() => void persistMeetingTitle(meetingTitle)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg glass-btn-primary disabled:opacity-60 text-white text-[11px] font-medium shrink-0"
                      >
                        {savingTitle && <LoadingSpinner className="h-3 w-3" />}
                        {savingTitle ? 'Saving...' : 'Save'}
                      </button>
                    )}
                    {titleSaved && meetingTitle.trim() === room.title && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 shrink-0 px-1.5">
                        <Check className="h-3 w-3" /> Saved
                      </span>
                    )}
                  </div>
                  {titleError && <p className="text-[11px] text-rose-600">{titleError}</p>}
                </div>
              )}

              {isHost && (
                <>
                  <div>
                    <button
                      type="button"
                      onClick={() => setAddOthersOpen(true)}
                      className="inline-flex items-center gap-2 rounded-full glass-btn-primary text-white px-4 py-2 text-xs font-medium transition"
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      <span>Add others</span>
                    </button>
                  </div>

                  <p className="text-xs leading-relaxed text-slate-600">
                    Or share this meeting link with others you want in the meeting
                  </p>

                  <div className="flex items-center justify-between gap-2 rounded-lg glass-input px-3 py-2.5">
                    <span className="text-xs font-mono text-slate-900 truncate">{meetingUrl}</span>
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      aria-label="Copy meeting link"
                      title="Copy meeting link"
                      className="shrink-0 p-1 rounded-md text-slate-600 hover:text-slate-950 hover:bg-white/30 transition"
                    >
                      {copiedLink ? (
                        <Check className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  <div className="flex items-start gap-2.5 pt-1">
                    <div className="h-6 w-6 rounded-full glass-subpanel flex items-center justify-center shrink-0 mt-0.5">
                      <Shield className="h-3.5 w-3.5 text-slate-800" />
                    </div>
                    <p className="text-xs leading-relaxed text-slate-600">
                      People who use this meeting link must get your permission before they can join.
                    </p>
                  </div>
                </>
              )}

              <div className="rounded-xl glass-subpanel p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-slate-600">Joined as</span>
                  {!editingJoinedAs && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftDisplayName(displayName);
                        setJoinedAsError(null);
                        setEditingJoinedAs(true);
                      }}
                      aria-label="Edit joined as name"
                      className="inline-flex items-center gap-1 rounded-md glass-btn-secondary px-2 py-0.5 text-[11px] font-medium text-slate-800 hover:text-slate-950 transition"
                    >
                      <Pencil className="h-3 w-3" />
                      Edit
                    </button>
                  )}
                </div>

                {editingJoinedAs ? (
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <input
                        id="prejoin-joined-as-input"
                        type="text"
                        autoFocus
                        maxLength={80}
                        value={draftDisplayName}
                        onChange={(e) => {
                          setDraftDisplayName(e.target.value);
                          setJoinedAsError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void persistJoinedAsName(draftDisplayName);
                          } else if (e.key === 'Escape') {
                            setEditingJoinedAs(false);
                            setDraftDisplayName(displayName);
                            setJoinedAsError(null);
                          }
                        }}
                        placeholder="Your display name"
                        className="flex-1 min-w-0 rounded-lg glass-input px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-500"
                      />
                      <button
                        type="button"
                        disabled={savingJoinedAs}
                        onClick={() => void persistJoinedAsName(draftDisplayName)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg glass-btn-primary disabled:opacity-60 text-white text-[11px] font-medium shrink-0"
                      >
                        {savingJoinedAs && <LoadingSpinner className="h-3 w-3" />}
                        {savingJoinedAs ? 'Saving...' : 'Save'}
                      </button>
                      <button
                        type="button"
                        disabled={savingJoinedAs}
                        onClick={() => {
                          setEditingJoinedAs(false);
                          setDraftDisplayName(displayName);
                          setJoinedAsError(null);
                        }}
                        className="px-2 py-1.5 rounded-lg glass-btn-secondary text-slate-800 text-[11px] font-medium shrink-0"
                      >
                        Cancel
                      </button>
                    </div>
                    <div className="text-[11px] text-slate-600 truncate">
                      {isGuest ? 'Guest participant' : userEmail}
                    </div>
                    {joinedAsError && <p className="text-[11px] text-rose-600">{joinedAsError}</p>}
                  </div>
                ) : (
                  <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-xs">
                    <span className="font-semibold text-slate-900">{displayName}</span>
                    {isGuest ? (
                      <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-slate-500/15 text-slate-700">
                        Guest
                      </span>
                    ) : (
                      <span className="text-[11px] text-slate-600 truncate">({userEmail})</span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Action Buttons: Join now and Cancel */}
            <div className="flex items-center justify-end gap-2.5 pt-4 border-t border-white/30">
              <Button
                type="button"
                variant="outline"
                onClick={handleCancel}
                disabled={submitting}
                className="px-4"
              >
                Cancel
              </Button>
              <Button
                type="button"
                onClick={() => void handleJoinNow()}
                disabled={submitting}
                className="px-5"
              >
                {submitting && <LoadingSpinner className="h-3.5 w-3.5" />}
                <span>{submitting ? 'Joining...' : 'Join now'}</span>
              </Button>
            </div>
          </section>
        </div>
      </div>

      {isHost && (
        <AddPeopleDialog
          open={addOthersOpen}
          onOpenChange={setAddOthersOpen}
          roomCode={room.code}
          meetingTitle={meetingTitle.trim() || room.title}
          meetingUrl={meetingUrl}
          hostEmail={userEmail}
        />
      )}
    </div>
  );
}
