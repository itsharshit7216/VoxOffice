import { Hand, Mic, MicOff, Pin, PinOff, Shield } from 'lucide-react';
import { LoadingCard } from '@/components/ui/empty-state';
import type { Participant, StageViewLayout } from '@/types';

interface UsersStageGridProps {
  participants: Participant[];
  selfId: string;
  presenterId: string;
  layout: StageViewLayout;
  pinnedUserId: string | null;
  onTogglePin: (userId: string) => void;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function ParticipantTile({
  participant,
  isSelf,
  isPresenter,
  isPinned,
  large = false,
  onTogglePin,
}: {
  participant: Participant;
  isSelf: boolean;
  isPresenter: boolean;
  isPinned: boolean;
  large?: boolean;
  onTogglePin: (userId: string) => void;
}) {
  const speaking = participant.online && participant.isSpeaking && !participant.isMuted;

  return (
    <div
      className={`group relative rounded-2xl glass-panel overflow-hidden flex flex-col items-center justify-center p-4 transition-all ${
        large ? 'min-h-[320px] sm:min-h-[380px]' : 'min-h-[190px] sm:min-h-[220px]'
      } ${
        speaking
          ? 'ring-2 ring-emerald-400/80 shadow-[0_0_28px_rgba(16,185,129,0.22)]'
          : ''
      } ${!participant.online ? 'opacity-65' : ''}`}
    >
      {/* Top badges: Raised hand + Pin control */}
      <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none">
        <div className="flex items-center gap-1.5">
          {participant.handRaised && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/90 text-slate-950 px-2.5 py-0.5 text-[11px] font-semibold shadow-sm backdrop-blur-md">
              <Hand className="h-3 w-3" />
              Hand raised
            </span>
          )}
          {!participant.online && (
            <span className="rounded-full glass-subpanel px-2 py-0.5 text-[10px] font-medium text-slate-600">
              Away
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onTogglePin(participant.id)}
          title={isPinned ? 'Unpin participant' : 'Pin participant'}
          className={`pointer-events-auto h-7 w-7 rounded-lg glass-btn-secondary flex items-center justify-center text-slate-700 hover:text-slate-950 transition ${
            isPinned ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
          }`}
        >
          {isPinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Center Avatar */}
      <div className="relative flex items-center justify-center my-3">
        {speaking && (
          <span
            className="absolute inset-0 -m-2 rounded-full border-2 border-emerald-400/60 animate-ping"
            style={{ animationDuration: '1.8s' }}
          />
        )}
        <div
          className={`${
            large ? 'h-24 w-24 text-2xl' : 'h-16 w-16 text-lg'
          } rounded-full flex items-center justify-center font-semibold text-white shadow-lg ring-2 ring-white/50 transition-transform ${
            speaking ? 'scale-105' : ''
          }`}
          style={{ backgroundColor: participant.color || '#7c5dfa' }}
        >
          {getInitials(participant.name)}
        </div>
      </div>

      {/* Bottom Name & Voice Pill */}
      <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between gap-2">
        <div className="min-w-0 inline-flex items-center gap-1.5 rounded-xl glass-subpanel px-2.5 py-1 max-w-[78%]">
          <span className="text-xs font-semibold text-slate-900 truncate">
            {participant.name}
            {isSelf ? ' (You)' : ''}
          </span>
          {(participant.role === 'HOST' || participant.role === 'CO_HOST') && (
            <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium bg-[#7c5dfa]/15 text-violet-900 shrink-0">
              <Shield className="h-2.5 w-2.5" />
              {participant.role === 'HOST' ? 'Host' : 'Co-Host'}
            </span>
          )}
          {isPresenter && participant.role !== 'HOST' && (
            <span className="rounded px-1.5 py-0.5 text-[10px] font-medium glass-subpanel text-slate-700 shrink-0">
              Presenter
            </span>
          )}
        </div>

        <div
          className={`h-7 px-2 rounded-xl flex items-center gap-1.5 text-[11px] font-medium border ${
            participant.isMuted || participant.forceMuted
              ? 'glass-subpanel text-slate-700'
              : speaking
                ? 'bg-emerald-500/25 border-emerald-400/60 text-emerald-900 backdrop-blur-md'
                : 'glass-subpanel text-slate-900'
          }`}
        >
          {participant.isMuted || participant.forceMuted ? (
            <MicOff className="h-3.5 w-3.5 text-rose-600" />
          ) : (
            <Mic className="h-3.5 w-3.5 text-emerald-600" />
          )}
          {!participant.isMuted && !participant.forceMuted && (
            <span className="w-8 h-1.5 rounded-full bg-white/40 overflow-hidden hidden sm:block">
              <span
                className="block h-full bg-emerald-500 transition-all duration-100"
                style={{ width: `${Math.min(100, Math.max(12, participant.audioLevel))}%` }}
              />
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function UsersStageGrid({
  participants,
  selfId,
  presenterId,
  layout,
  pinnedUserId,
  onTogglePin,
}: UsersStageGridProps) {
  const ordered = participants
    .filter((p) => p.online || p.id === selfId)
    .sort((a, b) => {
      if (a.id === pinnedUserId) return -1;
      if (b.id === pinnedUserId) return 1;
      if (a.isSpeaking !== b.isSpeaking) return a.isSpeaking ? -1 : 1;
      if (a.id === selfId) return -1;
      if (b.id === selfId) return 1;
      return a.joinedAt - b.joinedAt;
    });

  if (ordered.length === 0) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <LoadingCard
          label="Waiting for participants..."
          description="Connecting audio stage"
        />
      </div>
    );
  }

  const effectiveSpotlight =
    layout === 'spotlight' || layout === 'sidebar' || (layout === 'auto' && pinnedUserId !== null);

  if (effectiveSpotlight && ordered.length > 1) {
    const primary =
      ordered.find((p) => p.id === pinnedUserId) ||
      ordered.find((p) => p.isSpeaking && !p.isMuted) ||
      ordered.find((p) => p.id === presenterId) ||
      ordered[0];
    const others = ordered.filter((p) => p.id !== primary.id);

    if (layout === 'sidebar') {
      return (
        <div className="flex-1 min-h-0 p-4 flex flex-col lg:flex-row gap-4 overflow-y-auto">
          <div className="flex-1 min-h-[300px] flex flex-col">
            <ParticipantTile
              participant={primary}
              isSelf={primary.id === selfId}
              isPresenter={primary.id === presenterId}
              isPinned={primary.id === pinnedUserId}
              large
              onTogglePin={onTogglePin}
            />
          </div>
          <div className="w-full lg:w-72 shrink-0 grid grid-cols-2 lg:grid-cols-1 gap-3 auto-rows-max">
            {others.map((p) => (
              <ParticipantTile
                key={p.id}
                participant={p}
                isSelf={p.id === selfId}
                isPresenter={p.id === presenterId}
                isPinned={p.id === pinnedUserId}
                onTogglePin={onTogglePin}
              />
            ))}
          </div>
        </div>
      );
    }

    return (
      <div className="flex-1 min-h-0 p-4 flex flex-col gap-4 overflow-y-auto">
        <div className="flex-1 min-h-[280px] grid">
          <ParticipantTile
            participant={primary}
            isSelf={primary.id === selfId}
            isPresenter={primary.id === presenterId}
            isPinned={primary.id === pinnedUserId}
            large
            onTogglePin={onTogglePin}
          />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 shrink-0">
          {others.map((p) => (
            <ParticipantTile
              key={p.id}
              participant={p}
              isSelf={p.id === selfId}
              isPresenter={p.id === presenterId}
              isPinned={p.id === pinnedUserId}
              onTogglePin={onTogglePin}
            />
          ))}
        </div>
      </div>
    );
  }

  const gridClass =
    ordered.length === 1
      ? 'grid-cols-1 max-w-2xl mx-auto w-full'
      : ordered.length <= 4
        ? 'grid-cols-1 sm:grid-cols-2 max-w-5xl mx-auto w-full'
        : ordered.length <= 9
          ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 w-full'
          : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 w-full';

  return (
    <div className="flex-1 min-h-0 p-4 sm:p-6 overflow-y-auto flex items-center justify-center">
      <div className={`grid gap-4 auto-rows-fr ${gridClass}`}>
        {ordered.map((p) => (
          <ParticipantTile
            key={p.id}
            participant={p}
            isSelf={p.id === selfId}
            isPresenter={p.id === presenterId}
            isPinned={p.id === pinnedUserId}
            large={ordered.length === 1}
            onTogglePin={onTogglePin}
          />
        ))}
      </div>
    </div>
  );
}
