import { useState } from 'react';
import {
  MicOff,
  RotateCw,
  VideoOff,
  WifiOff,
  X,
} from 'lucide-react';
import { VIDEO_QUALITY_PROFILES, type VideoQualityTier } from '@/services/cameraManager';
import { LoadingSpinner } from '@/components/ui/empty-state';

export type MediaIssueKind = 'mic' | 'camera';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface MediaBannerCopy {
  title: string;
  hint: string;
  retryLabel: string;
}

export function getMediaBannerCopy(
  kind: MediaIssueKind,
  isPermissionDenied: boolean
): MediaBannerCopy {
  if (kind === 'mic') {
    return isPermissionDenied
      ? {
          title: 'Microphone is blocked',
          hint: 'Click the lock or mic icon in your browser address bar, select Allow, then retry.',
          retryLabel: 'Retry microphone',
        }
      : {
          title: 'Microphone unavailable',
          hint: 'Check that your microphone is connected and not used by another app, then retry.',
          retryLabel: 'Retry microphone',
        };
  }
  return isPermissionDenied
    ? {
        title: 'Camera is blocked',
        hint: 'Click the lock or camera icon in your browser address bar, select Allow, then retry.',
        retryLabel: 'Retry camera',
      }
    : {
        title: 'Camera unavailable',
        hint: 'Check that your camera is connected and not used by another app, then retry.',
        retryLabel: 'Retry camera',
      };
}

export interface NetworkBannerState {
  kind: 'offline' | 'reconnecting' | 'disconnected' | 'weak';
  tone: 'error' | 'warning';
  title: string;
  description: string;
  showRetry: boolean;
  showAudioOnlyCta: boolean;
}

export function getNetworkBannerState(input: {
  isOnline: boolean;
  connStatus?: ConnectionStatus;
  videoQuality: VideoQualityTier;
  weakReason?: string | null;
  audioOnly?: boolean;
  hasLocalCamera?: boolean;
}): NetworkBannerState | null {
  if (!input.isOnline) {
    return {
      kind: 'offline',
      tone: 'error',
      title: 'No internet connection',
      description: 'Your changes are saved locally and will sync automatically once you are back online.',
      showRetry: true,
      showAudioOnlyCta: false,
    };
  }

  if (input.connStatus === 'reconnecting') {
    return {
      kind: 'reconnecting',
      tone: 'warning',
      title: 'Reconnecting to the meeting…',
      description: 'Connection dropped. Pending edits are queued and will sync automatically.',
      showRetry: true,
      showAudioOnlyCta: false,
    };
  }

  if (input.connStatus === 'closed') {
    return {
      kind: 'disconnected',
      tone: 'error',
      title: 'Disconnected from the meeting',
      description: 'Live sync is paused. Retry or refresh the page to reconnect.',
      showRetry: true,
      showAudioOnlyCta: false,
    };
  }

  const isWeak = input.videoQuality !== 'high' || Boolean(input.weakReason);
  if (isWeak) {
    const reasonText = input.weakReason ? `${input.weakReason}. ` : '';
    const profileLabel = VIDEO_QUALITY_PROFILES[input.videoQuality].shortLabel;
    const description = input.audioOnly
      ? `${reasonText}Audio-only mode is on to keep voice and documents responsive.`
      : input.hasLocalCamera
        ? `${reasonText}Video quality lowered automatically to ${profileLabel} to keep audio smooth.`
        : `${reasonText}Switch to audio-only mode if calls or shared documents feel slow.`;
    return {
      kind: 'weak',
      tone: 'warning',
      title: 'Weak network detected',
      description,
      showRetry: false,
      showAudioOnlyCta: !input.audioOnly,
    };
  }

  return null;
}

interface MediaErrorBannerProps {
  kind: MediaIssueKind;
  message: string;
  isPermissionDenied?: boolean;
  onRetry: () => void;
  onDismiss?: () => void;
}

export function MediaErrorBanner({
  kind,
  message,
  isPermissionDenied = false,
  onRetry,
  onDismiss,
}: MediaErrorBannerProps) {
  const [copied, setCopied] = useState(false);
  const copy = getMediaBannerCopy(kind, isPermissionDenied);
  const Icon = kind === 'mic' ? MicOff : VideoOff;
  const host = typeof window !== 'undefined' ? window.location.host : '';

  return (
    <div
      role="alert"
      className="rounded-xl border border-rose-500/40 bg-rose-500/14 backdrop-blur-md p-3 space-y-2 shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <div className="h-6 w-6 rounded-lg bg-rose-500/20 text-rose-700 flex items-center justify-center shrink-0 mt-0.5">
            <Icon className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-semibold text-rose-900">{copy.title}</p>
            <p className="text-[11px] font-medium text-rose-800 leading-relaxed">{message}</p>
            <p className="text-[11px] text-rose-900/80 leading-relaxed">{copy.hint}</p>
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={`Dismiss ${kind} warning`}
            className="p-1 rounded-md text-rose-700 hover:bg-rose-500/15 shrink-0 transition"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 pl-8">
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 rounded-lg glass-btn-secondary px-2.5 py-1 text-[11px] font-medium text-slate-900 transition"
        >
          <RotateCw className="h-3 w-3" />
          <span>{copy.retryLabel}</span>
        </button>
        {isPermissionDenied && host && (
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(window.location.origin);
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1800);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg glass-btn-secondary px-2.5 py-1 text-[11px] font-medium text-slate-900 transition"
          >
            {copied ? 'Copied URL!' : `Copy ${host} for Chrome`}
          </button>
        )}
      </div>
    </div>
  );
}

interface NetworkStatusBannerProps {
  state: NetworkBannerState;
  onRetry?: () => void;
  onEnableAudioOnly?: () => void;
  onDismiss?: () => void;
}

export function NetworkStatusBanner({
  state,
  onRetry,
  onEnableAudioOnly,
  onDismiss,
}: NetworkStatusBannerProps) {
  const isError = state.tone === 'error';

  return (
    <div
      role="status"
      aria-live={isError ? 'assertive' : 'polite'}
      className={`rounded-xl border backdrop-blur-md p-3 shadow-sm ${
        isError
          ? 'border-rose-500/45 bg-rose-500/15 text-rose-950'
          : 'border-amber-500/45 bg-amber-500/18 text-amber-950'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2.5 min-w-0">
          <div
            className={`h-6 w-6 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
              isError ? 'bg-rose-500/20 text-rose-700' : 'bg-amber-500/25 text-amber-800'
            }`}
          >
            {state.kind === 'reconnecting' ? (
              <LoadingSpinner className="h-3.5 w-3.5" />
            ) : (
              <WifiOff className="h-3.5 w-3.5" />
            )}
          </div>
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-semibold leading-snug">{state.title}</p>
            <p className="text-[11px] opacity-90 leading-relaxed">{state.description}</p>
          </div>
        </div>
        {onDismiss && state.kind === 'weak' && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss weak network notice"
            className="p-1 rounded-md hover:bg-black/10 shrink-0 transition"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>

      {((state.showRetry && onRetry) || (state.showAudioOnlyCta && onEnableAudioOnly)) && (
        <div className="flex flex-wrap items-center gap-2 pl-8 pt-2">
          {state.showRetry && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 rounded-lg glass-btn-secondary px-2.5 py-1 text-[11px] font-medium text-slate-900 transition"
            >
              <RotateCw className="h-3 w-3" />
              <span>Retry now</span>
            </button>
          )}
          {state.showAudioOnlyCta && onEnableAudioOnly && (
            <button
              type="button"
              onClick={onEnableAudioOnly}
              className="inline-flex items-center gap-1.5 rounded-lg glass-btn-secondary px-2.5 py-1 text-[11px] font-medium text-slate-900 transition"
            >
              Switch to audio-only
            </button>
          )}
        </div>
      )}
    </div>
  );
}
