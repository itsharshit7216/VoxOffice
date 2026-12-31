import { useEffect, useRef, useState } from 'react';
import {
  AlertOctagon,
  ArrowLeft,
  Captions,
  FileText,
  FolderOpen,
  Hand,
  Headphones,
  HelpCircle,
  Languages,
  LayoutGrid,
  Lock,
  Maximize2,
  MessageSquare,
  MessageSquareWarning,
  Mic,
  MicOff,
  Minimize2,
  MonitorOff,
  MonitorUp,
  MoreVertical,
  PhoneOff,
  PictureInPicture2,
  Presentation,
  Settings,
  Shield,
  Smile,
  Sparkles,
  Users,
  Video,
  VideoOff,
  Volume2,
  Wrench,
} from 'lucide-react';

import type { VideoQualityTier } from '@/services/cameraManager';

export type MoreMenuAction =
  | 'adjust-view'
  | 'full-screen'
  | 'pip'
  | 'backgrounds'
  | 'report-problem'
  | 'report-abuse'
  | 'troubleshooting'
  | 'settings';

type ActivePopover = 'reactions' | 'tools' | 'translator' | 'more' | null;

const REACTION_EMOJIS = ['👍', '👏', '❤️', '🎉', '😂', '😮', '🤔', '🔥'];

export const SPEECH_LANGUAGES = [
  { code: 'en-US', label: 'English (US)' },
  { code: 'hi-IN', label: 'Hindi' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'de-DE', label: 'German' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ar-SA', label: 'Arabic' },
];

export const TARGET_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ar', label: 'Arabic' },
];

interface MeetingBottomBarProps {
  formattedTime: string;
  micMuted: boolean;
  camOn: boolean;
  audioOnly: boolean;
  videoQuality: VideoQualityTier;
  canSpeak: boolean;
  canUseTools: boolean;
  pttActive: boolean;
  handRaised: boolean;
  stageMode: 'users' | 'screen' | 'doc' | 'slides';
  isScreenSharing: boolean;
  captionsEnabled: boolean;
  translateEnabled: boolean;
  speakTranslation: boolean;
  sourceLang: string;
  targetLang: string;
  speechSupported: boolean;
  isFullscreen: boolean;
  isPipOpen: boolean;
  rightTab: 'host' | 'participants' | 'chat' | 'files';
  drawerOpen: boolean;
  participantCount: number;
  chatCount: number;
  filesCount: number;
  pendingCount: number;
  isController: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onToggleAudioOnly: () => void;
  onToggleHand: () => void;
  onSendReaction: (emoji: string) => void;
  onSelectStageTool: (mode: 'users' | 'doc' | 'slides') => void;
  onToggleScreenShare: () => void;
  onToggleCaptions: () => void;
  onToggleTranslate: () => void;
  onToggleSpeakTranslation: () => void;
  onChangeSourceLang: (lang: string) => void;
  onChangeTargetLang: (lang: string) => void;
  onSubmitManualCaption: (text: string) => void;
  onMoreAction: (action: MoreMenuAction) => void;
  onToggleDrawerTab: (tab: 'host' | 'participants' | 'chat' | 'files') => void;
  onLeaveRoom: () => void;
}

export function MeetingBottomBar({
  formattedTime,
  micMuted,
  camOn,
  audioOnly,
  videoQuality,
  canSpeak,
  canUseTools,
  pttActive,
  handRaised,
  stageMode,
  isScreenSharing,
  captionsEnabled,
  translateEnabled,
  speakTranslation,
  sourceLang,
  targetLang,
  speechSupported,
  isFullscreen,
  isPipOpen,
  rightTab,
  drawerOpen,
  participantCount,
  chatCount,
  filesCount,
  pendingCount,
  isController,
  onToggleMic,
  onToggleCam,
  onToggleAudioOnly,
  onToggleHand,
  onSendReaction,
  onSelectStageTool,
  onToggleScreenShare,
  onToggleCaptions,
  onToggleTranslate,
  onToggleSpeakTranslation,
  onChangeSourceLang,
  onChangeTargetLang,
  onSubmitManualCaption,
  onMoreAction,
  onToggleDrawerTab,
  onLeaveRoom,
}: MeetingBottomBarProps) {
  const [openPopover, setOpenPopover] = useState<ActivePopover>(null);
  const [manualCaption, setManualCaption] = useState('');
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onMouseDown = (evt: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(evt.target as Node)) {
        setOpenPopover(null);
      }
    };
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') setOpenPopover(null);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const togglePopover = (name: Exclude<ActivePopover, null>) => {
    setOpenPopover((prev) => (prev === name ? null : name));
  };

  const handleManualCaptionSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualCaption.trim()) return;
    onSubmitManualCaption(manualCaption.trim());
    setManualCaption('');
  };

  return (
    <div ref={barRef} className="no-print relative border-t glass-bar px-3 sm:px-5 py-2.5 shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* Left: Compact Timer */}
        <div className="hidden lg:flex items-center gap-2 text-xs text-slate-700 font-mono min-w-[80px]">
          <span>{formattedTime}</span>
        </div>

        {/* Center: Primary Call Controls */}
        <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 mx-auto">
          {/* Back to All Users (shown when viewing Word, PPT, or Screen Share) */}
          {stageMode !== 'users' && (
            <button
              type="button"
              onClick={() => onSelectStageTool('users')}
              title="Back to all users"
              aria-label="All users"
              className="h-10 px-3.5 rounded-full border glass-btn-secondary text-slate-900 hover:bg-white/30 text-xs font-medium inline-flex items-center gap-1.5 transition"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>All users</span>
            </button>
          )}

          {/* Mic Mute / Unmute */}
          <button
            type="button"
            onClick={onToggleMic}
            disabled={!canSpeak && micMuted}
            title={
              micMuted
                ? canSpeak
                  ? 'Unmute microphone (M)'
                  : 'Muted by host policy'
                : 'Mute microphone (M)'
            }
            className={`h-10 px-3.5 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              !micMuted
                ? 'bg-emerald-600/90 hover:bg-emerald-600 border-emerald-400/60 text-white shadow-sm'
                : canSpeak
                  ? 'glass-btn-secondary text-slate-900 hover:bg-white/30'
                  : 'glass-subpanel text-slate-500 opacity-75 cursor-not-allowed'
            }`}
          >
            {micMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            <span className="hidden sm:inline">
              {micMuted ? (canSpeak ? 'Unmute' : 'Locked') : pttActive ? 'PTT' : 'Mute'}
            </span>
          </button>

          {/* Camera On / Off (or Audio-only indicator) */}
          <button
            type="button"
            onClick={audioOnly ? onToggleAudioOnly : onToggleCam}
            title={
              audioOnly
                ? 'Audio-only mode is on — click to re-enable video'
                : camOn
                  ? `Turn off camera (V) · ${videoQuality === 'low' ? '180p' : videoQuality === 'medium' ? '240p' : '360p'}`
                  : 'Turn on camera (V)'
            }
            aria-label={
              audioOnly
                ? 'Exit audio-only mode'
                : camOn
                  ? 'Turn off camera'
                  : 'Turn on camera'
            }
            className={`h-10 px-3.5 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              audioOnly
                ? 'border-amber-400/60 bg-amber-500/20 hover:bg-amber-500/30 text-amber-950 backdrop-blur-md'
                : camOn
                  ? 'bg-emerald-600/90 hover:bg-emerald-600 border-emerald-400/60 text-white shadow-sm'
                  : 'glass-btn-secondary text-slate-900 hover:bg-white/30'
            }`}
          >
            {audioOnly ? (
              <Headphones className="h-4 w-4" />
            ) : camOn ? (
              <Video className="h-4 w-4" />
            ) : (
              <VideoOff className="h-4 w-4" />
            )}
            <span className="hidden sm:inline">
              {audioOnly ? 'Audio only' : camOn ? 'Stop video' : 'Start video'}
            </span>
            {!audioOnly && camOn && videoQuality !== 'high' && (
              <span className="hidden md:inline rounded-full bg-white/25 px-1.5 py-0.5 text-[10px] font-semibold">
                {videoQuality === 'low' ? '180p' : '240p'}
              </span>
            )}
          </button>

          {/* Hand Raise */}
          <button
            type="button"
            onClick={onToggleHand}
            title="Raise or lower hand (H)"
            aria-label={handRaised ? 'Lower hand' : 'Raise hand'}
            className={`h-10 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              handRaised
                ? 'bg-amber-400/90 border-amber-300 text-slate-950 shadow-sm'
                : 'glass-btn-secondary text-slate-900'
            }`}
          >
            <Hand className="h-4 w-4" />
            <span className="hidden md:inline">{handRaised ? 'Lower' : 'Hand'}</span>
          </button>

          {/* Reaction Emoji */}
          <div className="relative">
            {openPopover === 'reactions' && (
              <div
                role="dialog"
                aria-label="Reaction emojis"
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 z-50 rounded-2xl glass-menu px-2.5 py-2 flex items-center gap-1.5 whitespace-nowrap"
              >
                {REACTION_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => {
                      onSendReaction(emoji);
                      setOpenPopover(null);
                    }}
                    className="h-9 w-9 rounded-xl hover:bg-white/45 text-lg flex items-center justify-center transition hover:scale-110"
                    title={`Send ${emoji}`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
            <button
              type="button"
              onClick={() => togglePopover('reactions')}
              title="Send a reaction"
              aria-label="Reactions"
              aria-expanded={openPopover === 'reactions'}
              className={`h-10 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
                openPopover === 'reactions'
                  ? 'glass-btn-primary text-white'
                  : 'glass-btn-secondary text-slate-900'
              }`}
            >
              <Smile className="h-4 w-4" />
              <span className="hidden md:inline">React</span>
            </button>
          </div>

          {/* Tools (Word & PPT) */}
          <div className="relative">
            {openPopover === 'tools' && canUseTools && (
              <div
                role="dialog"
                aria-label="Meeting tools"
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 z-50 w-60 rounded-2xl glass-menu p-2 space-y-1"
              >
                <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                  Tools
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSelectStageTool('doc');
                    setOpenPopover(null);
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-left text-xs font-medium flex items-center gap-2.5 transition ${
                    stageMode === 'doc'
                      ? 'glass-btn-primary text-white'
                      : 'text-slate-900 hover:bg-white/45'
                  }`}
                >
                  <FileText className="h-4 w-4 shrink-0" />
                  <div className="min-w-0">
                    <div>Word Document</div>
                    <div
                      className={`text-[10px] ${
                        stageMode === 'doc' ? 'text-white/80' : 'text-slate-600'
                      }`}
                    >
                      Real-time collaborative doc
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSelectStageTool('slides');
                    setOpenPopover(null);
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-left text-xs font-medium flex items-center gap-2.5 transition ${
                    stageMode === 'slides'
                      ? 'glass-btn-primary text-white'
                      : 'text-slate-900 hover:bg-white/45'
                  }`}
                >
                  <Presentation className="h-4 w-4 shrink-0" />
                  <div className="min-w-0">
                    <div>PPT Slides</div>
                    <div
                      className={`text-[10px] ${
                        stageMode === 'slides' ? 'text-white/80' : 'text-slate-600'
                      }`}
                    >
                      Co-edit live presentation
                    </div>
                  </div>
                </button>
                {stageMode !== 'users' && (
                  <button
                    type="button"
                    onClick={() => {
                      onSelectStageTool('users');
                      setOpenPopover(null);
                    }}
                    className="w-full px-3 py-2 rounded-xl text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-2.5 transition border-t border-white/40 mt-1 pt-2"
                  >
                    <Users className="h-4 w-4 shrink-0" />
                    <span>Show all participants</span>
                  </button>
                )}
              </div>
            )}
            <button
              type="button"
              disabled={!canUseTools}
              onClick={() => {
                if (canUseTools) togglePopover('tools');
              }}
              title={
                canUseTools
                  ? 'Open Word or PPT collaboration tools'
                  : 'Word & PPT tools access restricted by host'
              }
              aria-label="Tools"
              aria-expanded={canUseTools && openPopover === 'tools'}
              className={`h-10 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
                !canUseTools
                  ? 'glass-subpanel text-slate-500 opacity-70 cursor-not-allowed'
                  : openPopover === 'tools' || stageMode === 'doc' || stageMode === 'slides'
                    ? 'glass-btn-primary text-white'
                    : 'glass-btn-secondary text-slate-900'
              }`}
            >
              {canUseTools ? <Wrench className="h-4 w-4" /> : <Lock className="h-3.5 w-3.5" />}
              <span>{canUseTools ? 'Tools' : 'Tools locked'}</span>
            </button>
          </div>

          {/* Meeting Files Button */}
          <button
            type="button"
            onClick={() => onToggleDrawerTab('files')}
            title="View, create, and import meeting files"
            aria-label="Files"
            className={`h-10 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              drawerOpen && rightTab === 'files'
                ? 'glass-btn-primary text-white'
                : 'glass-btn-secondary text-slate-900'
            }`}
          >
            <FolderOpen className="h-4 w-4" />
            <span className="hidden sm:inline">Files</span>
            {filesCount > 0 && (
              <span
                className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold ${
                  drawerOpen && rightTab === 'files'
                    ? 'bg-white/25 text-white'
                    : 'bg-[#7c5dfa]/15 text-violet-900'
                }`}
              >
                {filesCount}
              </span>
            )}
          </button>

          {/* Share Screen */}
          <button
            type="button"
            onClick={onToggleScreenShare}
            title={isScreenSharing ? 'Stop sharing screen' : 'Share your screen'}
            aria-label={isScreenSharing ? 'Stop share' : 'Share screen'}
            className={`h-10 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              isScreenSharing
                ? 'bg-emerald-600/90 hover:bg-emerald-600 border-emerald-400/60 text-white shadow-sm'
                : 'glass-btn-secondary text-slate-900'
            }`}
          >
            {isScreenSharing ? (
              <MonitorOff className="h-4 w-4" />
            ) : (
              <MonitorUp className="h-4 w-4" />
            )}
            <span className="hidden md:inline">{isScreenSharing ? 'Stop share' : 'Share screen'}</span>
          </button>

          {/* Translator (Captions & Translate speech) */}
          <div className="relative">
            {openPopover === 'translator' && (
              <div
                role="dialog"
                aria-label="Translator options"
                className="absolute bottom-full left-1/2 -translate-x-1/2 mb-3 z-50 w-80 max-w-[calc(100vw-2rem)] rounded-2xl glass-menu p-4 space-y-3"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <Languages className="h-4 w-4 text-violet-700" />
                    Translator &amp; Captions
                  </span>
                  <span className="text-[10px] font-mono text-slate-600">
                    {speechSupported ? 'Speech API ready' : 'Manual fallback'}
                  </span>
                </div>

                <div className="space-y-2 rounded-xl glass-subpanel p-3">
                  <label className="flex items-center justify-between gap-2 text-xs font-medium text-slate-900 cursor-pointer">
                    <span className="flex items-center gap-2">
                      <Captions className="h-3.5 w-3.5 text-slate-700" />
                      Live Captions
                    </span>
                    <input
                      type="checkbox"
                      checked={captionsEnabled}
                      onChange={onToggleCaptions}
                      className="accent-[#7c5dfa]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-2 text-xs font-medium text-slate-900 cursor-pointer">
                    <span className="flex items-center gap-2">
                      <Languages className="h-3.5 w-3.5 text-slate-700" />
                      Translate speech
                    </span>
                    <input
                      type="checkbox"
                      checked={translateEnabled}
                      onChange={onToggleTranslate}
                      className="accent-[#7c5dfa]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-2 text-xs font-medium text-slate-900 cursor-pointer">
                    <span className="flex items-center gap-2">
                      <Volume2 className="h-3.5 w-3.5 text-slate-700" />
                      Speak translated audio
                    </span>
                    <input
                      type="checkbox"
                      checked={speakTranslation}
                      onChange={onToggleSpeakTranslation}
                      className="accent-[#7c5dfa]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-medium text-slate-600 mb-1">
                      Spoken language
                    </label>
                    <select
                      value={sourceLang}
                      onChange={(e) => onChangeSourceLang(e.target.value)}
                      className="w-full rounded-lg glass-input px-2 py-1.5 text-xs text-slate-900"
                    >
                      {SPEECH_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-medium text-slate-600 mb-1">
                      Translate to
                    </label>
                    <select
                      value={targetLang}
                      onChange={(e) => onChangeTargetLang(e.target.value)}
                      className="w-full rounded-lg glass-input px-2 py-1.5 text-xs text-slate-900"
                    >
                      {TARGET_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <form onSubmit={handleManualCaptionSubmit} className="flex items-center gap-1.5 pt-1">
                  <input
                    type="text"
                    value={manualCaption}
                    onChange={(e) => setManualCaption(e.target.value)}
                    placeholder="Send live caption line..."
                    className="flex-1 min-w-0 rounded-lg glass-input px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-500"
                  />
                  <button
                    type="submit"
                    className="px-2.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium shrink-0"
                  >
                    Send
                  </button>
                </form>
              </div>
            )}
            <button
              type="button"
              onClick={() => togglePopover('translator')}
              title="Captions & Translate speech"
              aria-label="Translator"
              aria-expanded={openPopover === 'translator'}
              className={`h-10 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
                openPopover === 'translator' || captionsEnabled || translateEnabled
                  ? 'glass-btn-primary text-white'
                  : 'glass-btn-secondary text-slate-900'
              }`}
            >
              <Languages className="h-4 w-4" />
              <span className="hidden md:inline">Translator</span>
            </button>
          </div>

          {/* Three Dots (More Options) */}
          <div className="relative">
            {openPopover === 'more' && (
              <div
                role="menu"
                aria-label="More meeting options"
                className="absolute bottom-full right-0 mb-3 z-50 w-72 sm:w-80 max-w-[calc(100vw-2rem)] rounded-2xl glass-menu py-2 text-slate-900"
              >
                {/* Top Recording status block matching screenshot */}
                <div
                  aria-disabled="true"
                  className="px-3.5 py-2.5 flex items-start gap-3 opacity-65 cursor-not-allowed select-none"
                >
                  <span className="mt-0.5 text-slate-600">
                    <svg
                      className="h-4 w-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <circle cx="12" cy="12" r="4" fill="currentColor" />
                    </svg>
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-800">Recording unavailable</div>
                    <div className="text-[11px] text-slate-600">
                      You&apos;re not allowed to record this video call
                    </div>
                  </div>
                </div>

                <div className="my-1 border-t border-white/45" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('adjust-view');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <LayoutGrid className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>Adjust view</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('full-screen');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-4 w-4 text-slate-700 shrink-0" />
                  ) : (
                    <Maximize2 className="h-4 w-4 text-slate-700 shrink-0" />
                  )}
                  <span>{isFullscreen ? 'Exit full screen' : 'Full screen'}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('pip');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <PictureInPicture2 className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>{isPipOpen ? 'Close picture-in-picture' : 'Open picture-in-picture'}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onToggleAudioOnly();
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center justify-between gap-3 transition"
                >
                  <span className="flex items-center gap-3 min-w-0">
                    <Headphones className="h-4 w-4 text-slate-700 shrink-0" />
                    <span className="min-w-0">
                      <span className="block">Audio-only mode</span>
                      <span className="block text-[10px] font-normal text-slate-600">
                        Turns off all video to save bandwidth
                      </span>
                    </span>
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold shrink-0 ${
                      audioOnly
                        ? 'bg-amber-500/25 text-amber-950 border border-amber-400/60'
                        : 'glass-subpanel text-slate-600'
                    }`}
                  >
                    {audioOnly ? 'On' : 'Off'}
                  </span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('backgrounds');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <Sparkles className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>Backgrounds and effects</span>
                </button>

                <div className="my-1 border-t border-white/45" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('report-problem');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <MessageSquareWarning className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>Report a problem</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('report-abuse');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <AlertOctagon className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>Report abuse</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('troubleshooting');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <HelpCircle className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>Troubleshooting &amp; help</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onMoreAction('settings');
                    setOpenPopover(null);
                  }}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-900 hover:bg-white/45 flex items-center gap-3 transition"
                >
                  <Settings className="h-4 w-4 text-slate-700 shrink-0" />
                  <span>Settings</span>
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => togglePopover('more')}
              title="More options"
              aria-label="More options"
              aria-expanded={openPopover === 'more'}
              className={`h-10 w-10 rounded-full border inline-flex items-center justify-center transition ${
                openPopover === 'more'
                  ? 'glass-btn-primary text-white'
                  : 'glass-btn-secondary text-slate-900'
              }`}
            >
              <MoreVertical className="h-4 w-4" />
            </button>
          </div>

          {/* Leave Meeting */}
          <button
            type="button"
            onClick={onLeaveRoom}
            title="Leave call"
            aria-label="Leave"
            className="h-10 px-4 rounded-full bg-rose-600 hover:bg-rose-500 border border-rose-400/60 text-white text-xs font-medium inline-flex items-center gap-1.5 shadow-sm transition"
          >
            <PhoneOff className="h-4 w-4" />
            <span>Leave</span>
          </button>
        </div>

        {/* Right: Basic Requirements (People, Chat, Host) */}
        <div className="flex items-center gap-1.5 ml-auto lg:ml-0">
          <button
            type="button"
            onClick={() => onToggleDrawerTab('participants')}
            title="Participants"
            aria-label="People"
            className={`h-9 px-2.5 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              drawerOpen && rightTab === 'participants'
                ? 'glass-btn-primary text-white'
                : 'glass-btn-secondary text-slate-900'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            <span>{participantCount}</span>
          </button>

          <button
            type="button"
            onClick={() => onToggleDrawerTab('chat')}
            title="Meeting chat"
            aria-label="Chat"
            className={`h-9 px-2.5 rounded-full border text-xs font-medium inline-flex items-center gap-1.5 transition ${
              drawerOpen && rightTab === 'chat'
                ? 'glass-btn-primary text-white'
                : 'glass-btn-secondary text-slate-900'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>{chatCount}</span>
          </button>

          {isController && (
            <button
              type="button"
              onClick={() => onToggleDrawerTab('host')}
              title="Host controls"
              aria-label="Host controls"
              className={`h-9 px-2.5 rounded-full border text-xs font-medium inline-flex items-center gap-1 transition ${
                drawerOpen && rightTab === 'host'
                  ? 'glass-btn-primary text-white'
                  : 'glass-btn-secondary text-slate-900'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Host</span>
              {pendingCount > 0 && (
                <span className="px-1.5 rounded-full text-[10px] bg-amber-400 text-slate-950 font-semibold">
                  {pendingCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
