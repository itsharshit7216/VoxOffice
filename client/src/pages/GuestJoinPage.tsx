import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Lock, LogIn, Radio, Shield, UserRound, Users } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/empty-state';
import { LoaderOne } from '@/components/ui/loader';
import { type GuestRoomInfo, joinMeetingAsGuest } from '@/services/api';
import type { RoomSnapshot } from '@/types';

export type GuestJoinResult =
  | { status: 'ACTIVE'; token: string; participantId: string; room: RoomSnapshot }
  | {
      status: 'WAITING';
      ticketToken: string;
      waitId: string;
      roomMeta: { code: string; title: string; agenda: string };
    };

interface GuestJoinPageProps {
  code: string;
  roomInfo: GuestRoomInfo | null;
  loadingInfo: boolean;
  infoError: string | null;
  leftRoomTitle?: string | null;
  onJoined: (result: GuestJoinResult) => void;
  onDismissLeft?: () => void;
}

export function GuestJoinPage({
  code,
  roomInfo,
  loadingInfo,
  infoError,
  leftRoomTitle,
  onJoined,
  onDismissLeft,
}: GuestJoinPageProps) {
  const cleanCode = code.toUpperCase();
  const [displayName, setDisplayName] = useState('');
  const [passcode, setPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signInUrl = `/login?next=${encodeURIComponent(`/room/${cleanCode}`)}`;

  const isEnded = roomInfo?.status === 'ENDED';
  const isLocked = Boolean(roomInfo?.isLocked);
  const isFull = Boolean(roomInfo?.isFull);
  const blocked = Boolean(isEnded || isLocked || isFull);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = displayName.trim();
    if (!cleanName) {
      setError('Enter your name to join the meeting.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await joinMeetingAsGuest({
        code: cleanCode,
        displayName: cleanName,
        passcode: roomInfo?.hasPasscode ? passcode : undefined,
      });
      onJoined(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join meeting as guest.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loadingInfo) {
    return (
      <div
        className="min-h-screen flex items-center justify-center p-6 bg-transparent"
        role="status"
        aria-label="Loading meeting"
      >
        <LoaderOne aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-transparent">
      <div className="w-full max-w-md rounded-2xl glass-panel p-6 sm:p-7 space-y-5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl glass-btn-primary text-white flex items-center justify-center shrink-0">
              <Radio className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold text-slate-900">VoxBoard</div>
              <div className="text-[11px] font-mono text-slate-600">{cleanCode}</div>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded-full glass-subpanel px-2.5 py-1 text-[10px] font-semibold text-slate-700 shrink-0">
            <UserRound className="h-3 w-3" />
            Guest access
          </span>
        </div>

        {leftRoomTitle && (
          <div className="rounded-xl border border-violet-400/40 bg-violet-500/10 p-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold text-violet-950">You left the meeting</div>
              <div className="text-xs text-violet-900 truncate">{leftRoomTitle}</div>
            </div>
            {onDismissLeft && (
              <button
                type="button"
                onClick={onDismissLeft}
                className="text-[11px] font-medium text-violet-900 hover:underline shrink-0"
              >
                OK
              </button>
            )}
          </div>
        )}

        {infoError || !roomInfo ? (
          <div className="space-y-4">
            <div className="space-y-1">
              <h1 className="text-base font-semibold text-slate-900">Meeting unavailable</h1>
              <p className="text-xs text-slate-600">
                {infoError || 'This meeting link could not be found.'}
              </p>
            </div>
            <Link
              to={signInUrl}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg glass-btn-primary px-4 py-2.5 text-xs font-medium text-white transition"
            >
              <LogIn className="h-3.5 w-3.5" />
              Sign in to VoxBoard
            </Link>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <h1 className="text-lg font-semibold text-slate-900 leading-snug">
                {roomInfo.title}
              </h1>
              {roomInfo.agenda && (
                <p className="text-xs text-slate-600 leading-relaxed">{roomInfo.agenda}</p>
              )}
            </div>

            {isEnded && (
              <div className="rounded-xl border border-slate-400/40 bg-slate-500/10 px-3 py-2.5 text-xs text-slate-800 font-medium">
                This meeting has ended and is no longer accepting guests.
              </div>
            )}
            {!isEnded && isLocked && (
              <div className="rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2.5 text-xs text-amber-950 font-medium flex items-center gap-2">
                <Lock className="h-3.5 w-3.5 shrink-0" />
                <span>This meeting is locked by the host.</span>
              </div>
            )}
            {!isEnded && !isLocked && isFull && (
              <div className="rounded-xl border border-rose-400/50 bg-rose-500/15 px-3 py-2.5 text-xs text-rose-900 font-medium flex items-center gap-2">
                <Users className="h-3.5 w-3.5 shrink-0" />
                <span>This meeting is full (maximum 12 participants).</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3.5">
              <div className="space-y-1.5">
                <label htmlFor="guest-display-name" className="block text-xs font-medium text-slate-800">
                  Your name
                </label>
                <input
                  id="guest-display-name"
                  type="text"
                  required
                  autoFocus={!blocked}
                  maxLength={60}
                  disabled={blocked || submitting}
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    setError(null);
                  }}
                  placeholder="Enter your name"
                  className="w-full rounded-lg glass-input px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
                />
              </div>

              {roomInfo.hasPasscode && (
                <div className="space-y-1.5">
                  <label htmlFor="guest-passcode" className="block text-xs font-medium text-slate-800">
                    Meeting passcode
                  </label>
                  <input
                    id="guest-passcode"
                    type="password"
                    required
                    disabled={blocked || submitting}
                    value={passcode}
                    onChange={(e) => {
                      setPasscode(e.target.value);
                      setError(null);
                    }}
                    placeholder="Enter passcode"
                    className="w-full rounded-lg glass-input px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-500 disabled:opacity-60"
                  />
                </div>
              )}

              {roomInfo.waitingRoomEnabled && !blocked && (
                <div className="flex items-start gap-2 rounded-xl glass-subpanel px-3 py-2 text-[11px] text-slate-700">
                  <Shield className="h-3.5 w-3.5 shrink-0 mt-0.5 text-violet-700" />
                  <span>The host will admit you from the waiting room before you join.</span>
                </div>
              )}

              {error && (
                <p role="alert" className="text-xs font-medium text-rose-700">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={blocked || submitting || !displayName.trim()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg glass-btn-primary disabled:opacity-55 px-4 py-2.5 text-sm font-medium text-white transition"
              >
                {submitting && <LoadingSpinner className="h-4 w-4" />}
                <span>{submitting ? 'Joining...' : 'Join as guest'}</span>
              </button>
            </form>

            <div className="pt-3 border-t border-white/30 flex items-center justify-between gap-2 text-xs text-slate-600">
              <span>Have a VoxBoard account?</span>
              <Link
                to={signInUrl}
                className="font-semibold text-violet-800 hover:text-violet-950 hover:underline transition"
              >
                Sign in instead
              </Link>
            </div>

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Guests can join voice, video, chat, and live documents in this meeting without creating
              an account. Sign in to create or import saved files.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
