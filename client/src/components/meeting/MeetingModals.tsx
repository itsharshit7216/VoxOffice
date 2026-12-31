import { useState } from 'react';
import { X } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/empty-state';
import { updateProfilePreferences } from '@/services/api';
import { getAudioPreferences, saveAudioPreferences } from '@/services/audioPrefs';
import {
  type CameraDeviceInfo,
  VIDEO_QUALITY_PROFILES,
  type VideoQualityTier,
} from '@/services/cameraManager';
import type { AudioDeviceInfo } from '@/services/voiceEngine';
import type {
  Participant,
  StageBackgroundEffect,
  StageViewLayout,
} from '@/types';

export type ActiveMeetingModal =
  | 'adjust-view'
  | 'backgrounds'
  | 'report-problem'
  | 'report-abuse'
  | 'troubleshooting'
  | 'settings'
  | null;

interface MeetingModalsProps {
  openModal: ActiveMeetingModal;
  onClose: () => void;
  viewLayout: StageViewLayout;
  onChangeViewLayout: (layout: StageViewLayout) => void;
  bgEffect: StageBackgroundEffect;
  onChangeBgEffect: (effect: StageBackgroundEffect) => void;
  participants: Participant[];
  connStatus: string;
  micMode: string;
  camOn: boolean;
  audioOnly: boolean;
  videoQuality: VideoQualityTier;
  onToggleAudioOnly: (enabled: boolean) => void;
  formattedTime: string;
  audioDevices: AudioDeviceInfo[];
  selectedDeviceId: string;
  onSelectAudioDevice: (deviceId: string) => void;
  cameraDevices: CameraDeviceInfo[];
  selectedCameraId: string;
  onSelectCameraDevice: (deviceId: string) => void;
  onReportProblemSubmitted: (details: string) => void;
  onReportAbuseSubmitted: (targetName: string, reason: string) => void;
  onSettingsSaved: () => void;
}

const VIEW_OPTIONS: { id: StageViewLayout; title: string; desc: string }[] = [
  { id: 'auto', title: 'Auto', desc: 'Adapts dynamically to active speakers & pins' },
  { id: 'tiled', title: 'Tiled', desc: 'Equal-size glass tiles for all participants' },
  { id: 'spotlight', title: 'Spotlight', desc: 'Large active focus stage with bottom strip' },
  { id: 'sidebar', title: 'Sidebar', desc: 'Main speaker left with vertical side rail' },
];

const BG_OPTIONS: {
  id: StageBackgroundEffect;
  title: string;
  desc: string;
  swatch: string;
}[] = [
  {
    id: 'default',
    title: 'Liquid Glass (Default)',
    desc: 'Pure translucent glass over page theme',
    swatch: 'from-white/70 to-indigo-200/60',
  },
  {
    id: 'aurora',
    title: 'Aurora Bloom',
    desc: 'Soft violet and cyan glass shimmer',
    swatch: 'from-violet-400/50 via-fuchsia-300/40 to-sky-300/50',
  },
  {
    id: 'mist',
    title: 'Frosted Mist',
    desc: 'Bright diffused frosted pearl haze',
    swatch: 'from-slate-100/80 to-indigo-100/60',
  },
  {
    id: 'deep',
    title: 'Deep Studio',
    desc: 'Cool twilight tint for sharp focus',
    swatch: 'from-indigo-500/40 to-slate-700/40',
  },
];

export function MeetingModals({
  openModal,
  onClose,
  viewLayout,
  onChangeViewLayout,
  bgEffect,
  onChangeBgEffect,
  participants,
  connStatus,
  micMode,
  camOn,
  audioOnly,
  videoQuality,
  onToggleAudioOnly,
  formattedTime,
  audioDevices,
  selectedDeviceId,
  onSelectAudioDevice,
  cameraDevices,
  selectedCameraId,
  onSelectCameraDevice,
  onReportProblemSubmitted,
  onReportAbuseSubmitted,
  onSettingsSaved,
}: MeetingModalsProps) {
  const initialPrefs = getAudioPreferences();
  const [problemDetails, setProblemDetails] = useState('');
  const [abuseTarget, setAbuseTarget] = useState(participants[0]?.name || 'Participant');
  const [abuseReason, setAbuseReason] = useState('');
  const [joinMuted, setJoinMuted] = useState(initialPrefs.joinMuted);
  const [joinCameraOff, setJoinCameraOff] = useState(initialPrefs.joinCameraOff);
  const [audioOnlyDraft, setAudioOnlyDraft] = useState(audioOnly);
  const [pushToTalk, setPushToTalk] = useState(initialPrefs.pushToTalk);
  const [savingSettings, setSavingSettings] = useState(false);

  if (!openModal) return null;

  const titleMap: Record<Exclude<ActiveMeetingModal, null>, string> = {
    'adjust-view': 'Adjust view',
    backgrounds: 'Backgrounds and effects',
    'report-problem': 'Report a problem',
    'report-abuse': 'Report abuse',
    troubleshooting: 'Troubleshooting & help',
    settings: 'Meeting settings',
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    saveAudioPreferences({
      defaultMicDeviceId: selectedDeviceId,
      defaultCameraDeviceId: selectedCameraId,
      joinMuted,
      joinCameraOff,
      audioOnlyMode: audioOnlyDraft,
      pushToTalk,
    });
    if (audioOnlyDraft !== audioOnly) {
      onToggleAudioOnly(audioOnlyDraft);
    }
    try {
      await updateProfilePreferences({
        defaultMicDeviceId: selectedDeviceId,
        joinMuted,
        pushToTalk,
      });
    } catch {
      // keep local prefs
    } finally {
      setSavingSettings(false);
      onSettingsSaved();
      onClose();
    }
  };

  return (
    <div className="no-print fixed inset-0 z-50 bg-slate-950/20 backdrop-blur-sm flex items-center justify-center p-4">
      <div
        role="dialog"
        aria-label={titleMap[openModal]}
        className="w-full max-w-md rounded-2xl glass-menu p-5 space-y-4 text-slate-900"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-slate-900">{titleMap[openModal]}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="h-7 w-7 rounded-lg glass-btn-secondary flex items-center justify-center text-slate-700 hover:text-slate-950"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {openModal === 'adjust-view' && (
          <div className="grid grid-cols-2 gap-2.5">
            {VIEW_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  onChangeViewLayout(opt.id);
                  onClose();
                }}
                className={`p-3 rounded-xl text-left transition border ${
                  viewLayout === opt.id
                    ? 'glass-btn-primary text-white border-white/50'
                    : 'glass-subpanel text-slate-900 hover:bg-white/25'
                }`}
              >
                <div className="text-xs font-semibold">{opt.title}</div>
                <div
                  className={`text-[11px] mt-0.5 ${
                    viewLayout === opt.id ? 'text-white/85' : 'text-slate-600'
                  }`}
                >
                  {opt.desc}
                </div>
              </button>
            ))}
          </div>
        )}

        {openModal === 'backgrounds' && (
          <div className="grid grid-cols-2 gap-2.5">
            {BG_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  onChangeBgEffect(opt.id);
                  onClose();
                }}
                className={`p-3 rounded-xl text-left transition border ${
                  bgEffect === opt.id
                    ? 'glass-btn-primary text-white border-white/50'
                    : 'glass-subpanel text-slate-900 hover:bg-white/25'
                }`}
              >
                <div className={`h-8 w-full rounded-lg bg-gradient-to-br ${opt.swatch} mb-2 border border-white/40`} />
                <div className="text-xs font-semibold">{opt.title}</div>
                <div
                  className={`text-[11px] mt-0.5 ${
                    bgEffect === opt.id ? 'text-white/85' : 'text-slate-600'
                  }`}
                >
                  {opt.desc}
                </div>
              </button>
            ))}
          </div>
        )}

        {openModal === 'report-problem' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!problemDetails.trim()) return;
              onReportProblemSubmitted(problemDetails.trim());
              setProblemDetails('');
              onClose();
            }}
            className="space-y-3"
          >
            <p className="text-xs text-slate-600">
              Describe audio, connection, or screen-share issues encountered in this meeting.
            </p>
            <textarea
              required
              rows={3}
              value={problemDetails}
              onChange={(e) => setProblemDetails(e.target.value)}
              placeholder="Describe what happened..."
              className="w-full rounded-xl glass-input px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium"
              >
                Submit report
              </button>
            </div>
          </form>
        )}

        {openModal === 'report-abuse' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!abuseReason.trim()) return;
              onReportAbuseSubmitted(abuseTarget, abuseReason.trim());
              setAbuseReason('');
              onClose();
            }}
            className="space-y-3"
          >
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                Participant
              </label>
              <select
                value={abuseTarget}
                onChange={(e) => setAbuseTarget(e.target.value)}
                className="w-full rounded-lg glass-input px-2.5 py-2 text-xs text-slate-900"
              >
                {participants.map((p) => (
                  <option key={p.id} value={p.name}>
                    {p.name} ({p.role})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Reason</label>
              <textarea
                required
                rows={3}
                value={abuseReason}
                onChange={(e) => setAbuseReason(e.target.value)}
                placeholder="Reason for reporting..."
                className="w-full rounded-xl glass-input px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium"
              >
                Report abuse
              </button>
            </div>
          </form>
        )}

        {openModal === 'troubleshooting' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-xl glass-subpanel p-3 space-y-1.5">
              <div className="flex justify-between">
                <span className="text-slate-600">Realtime WebSocket</span>
                <span className="font-mono font-medium text-slate-900">{connStatus}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Microphone Mode</span>
                <span className="font-mono font-medium text-slate-900">{micMode}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Camera</span>
                <span className="font-mono font-medium text-slate-900">
                  {audioOnly ? 'Audio-only' : camOn ? 'On' : 'Off'}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Video Quality</span>
                <span className="font-mono font-medium text-slate-900">
                  {audioOnly ? 'Disabled (Audio-only)' : VIDEO_QUALITY_PROFILES[videoQuality].label}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Connected Users</span>
                <span className="font-mono font-medium text-slate-900">
                  {participants.filter((p) => p.online).length} / {participants.length}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Elapsed Session</span>
                <span className="font-mono font-medium text-slate-900">{formattedTime}</span>
              </div>
            </div>

            <div className="rounded-xl glass-subpanel p-3 space-y-1">
              <div className="font-semibold text-slate-900">Keyboard Shortcuts</div>
              <div className="text-[11px] text-slate-600">
                <span className="font-mono font-semibold text-slate-800">M</span> Mute / Unmute ·{' '}
                <span className="font-mono font-semibold text-slate-800">V</span> Camera On / Off ·{' '}
                <span className="font-mono font-semibold text-slate-800">H</span> Raise Hand ·{' '}
                <span className="font-mono font-semibold text-slate-800">Space</span> Push-to-Talk
              </div>
            </div>
          </div>
        )}

        {openModal === 'settings' && (
          <form onSubmit={handleSaveSettings} className="space-y-3 text-xs">
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                Microphone input
              </label>
              <select
                value={selectedDeviceId}
                onChange={(e) => onSelectAudioDevice(e.target.value)}
                className="w-full rounded-lg glass-input px-2.5 py-2 text-xs text-slate-900"
              >
                <option value="">System default</option>
                {audioDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">
                Camera input
              </label>
              <select
                value={selectedCameraId}
                onChange={(e) => onSelectCameraDevice(e.target.value)}
                className="w-full rounded-lg glass-input px-2.5 py-2 text-xs text-slate-900"
              >
                <option value="">System default</option>
                {cameraDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-center justify-between gap-2 rounded-xl glass-subpanel px-3 py-2.5 cursor-pointer">
              <span>Join meetings muted by default</span>
              <input
                type="checkbox"
                checked={joinMuted}
                onChange={(e) => setJoinMuted(e.target.checked)}
                className="accent-[#7c5dfa]"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl glass-subpanel px-3 py-2.5 cursor-pointer">
              <span>Join meetings with camera off by default</span>
              <input
                type="checkbox"
                checked={joinCameraOff}
                onChange={(e) => setJoinCameraOff(e.target.checked)}
                className="accent-[#7c5dfa]"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl glass-subpanel px-3 py-2.5 cursor-pointer">
              <span>Audio-only mode (save bandwidth)</span>
              <input
                type="checkbox"
                checked={audioOnlyDraft}
                onChange={(e) => setAudioOnlyDraft(e.target.checked)}
                className="accent-[#7c5dfa]"
              />
            </label>

            <label className="flex items-center justify-between gap-2 rounded-xl glass-subpanel px-3 py-2.5 cursor-pointer">
              <span>Enable Spacebar Push-to-Talk</span>
              <input
                type="checkbox"
                checked={pushToTalk}
                onChange={(e) => setPushToTalk(e.target.checked)}
                className="accent-[#7c5dfa]"
              />
            </label>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSettings}
                className="px-4 py-1.5 rounded-lg glass-btn-primary disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                {savingSettings && <LoadingSpinner className="h-3.5 w-3.5" />}
                <span>{savingSettings ? 'Saving...' : 'Save settings'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
