import { useState } from 'react';
import {
  Crown,
  FileText,
  Hand,
  Mic,
  MicOff,
  Presentation,
  Radio,
  Search,
  UserMinus,
  UserPlus,
  Users,
  Video,
  Wrench,
} from 'lucide-react';
import { EmptyState } from '@/components/ui/empty-state';
import { effectiveCanUseTools } from '@/lib/permissions';
import type { RoomRealtimeClient } from '@/services/roomClient';
import type { Participant, Role, RoomSnapshot } from '@/types';

interface ParticipantsPanelProps {
  client: RoomRealtimeClient;
  room: RoomSnapshot;
  self: Participant;
  onAddPeople?: () => void;
}

export function ParticipantsPanel({
  client,
  room,
  self,
  onAddPeople,
}: ParticipantsPanelProps) {
  const [query, setQuery] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const isController = self.role === 'HOST' || self.role === 'CO_HOST';
  const isPrimaryHost = self.role === 'HOST';

  const filtered = room.participants
    .filter((p) => p.online || p.id === self.id)
    .filter((p) =>
      `${p.name} ${p.email} ${p.role}`.toLowerCase().includes(query.trim().toLowerCase())
    )
    .sort((a, b) => {
      if (a.role === 'HOST') return -1;
      if (b.role === 'HOST') return 1;
      return a.joinedAt - b.joinedAt;
    });

  return (
    <div className="flex flex-col h-full">
      <div className="p-3 border-b border-white/30 flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="h-3.5 w-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search people..."
            className="w-full rounded-lg glass-input pl-8 pr-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-500 transition"
          />
        </div>
        <span
          title="Room participant capacity (optimized for peer-to-peer audio and video)"
          className="shrink-0 rounded-md glass-subpanel px-2 py-1 text-[10px] font-semibold text-slate-700"
        >
          {room.participants.length}/12
        </span>
        {onAddPeople && (
          <button
            type="button"
            onClick={onAddPeople}
            className="shrink-0 inline-flex items-center gap-1 rounded-lg glass-btn-primary px-2.5 py-1.5 text-xs font-medium text-white transition"
          >
            <UserPlus className="h-3.5 w-3.5" />
            <span>Add</span>
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {filtered.length === 0 ? (
          <EmptyState
            compact
            icon={query.trim() ? Search : Users}
            title={query.trim() ? 'No matching participants' : 'No participants yet'}
            description={
              query.trim()
                ? `No one matches "${query.trim()}".`
                : 'Share the meeting link to invite others.'
            }
            action={
              query.trim() ? (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="px-3 py-1 rounded-lg glass-btn-secondary text-[11px] font-medium text-slate-900 transition"
                >
                  Clear search
                </button>
              ) : undefined
            }
          />
        ) : filtered.map((p) => {
          const isMe = p.id === self.id;
          const isActivePresenter = room.presenter.presenterId === p.id;
          const canManageTarget =
            isController && !isMe && p.role !== 'HOST' && (p.role !== 'CO_HOST' || isPrimaryHost);

          return (
            <div
              key={p.id}
              className={`rounded-xl border p-2.5 transition ${
                p.isSpeaking
                  ? 'border-emerald-500/50 bg-emerald-500/15 backdrop-blur-md'
                  : 'glass-subpanel hover:bg-white/20'
              } ${!p.online ? 'opacity-55' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className="h-7 w-7 rounded-full flex items-center justify-center text-[10px] font-semibold text-white shrink-0 relative shadow-sm"
                    style={{ backgroundColor: p.color }}
                  >
                    {p.name.slice(0, 2).toUpperCase()}
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-white ${
                        p.online ? 'bg-emerald-500' : 'bg-slate-400'
                      }`}
                    />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 truncate flex items-center gap-1">
                      {p.name}
                      {isMe && <span className="text-[10px] text-slate-600">(you)</span>}
                      {p.isGuest && (
                        <span className="rounded px-1 py-0.5 text-[9px] font-semibold bg-slate-500/15 text-slate-700 shrink-0">
                          Guest
                        </span>
                      )}
                      {p.role === 'HOST' && <Crown className="h-3 w-3 text-amber-600" />}
                      {p.handRaised && <Hand className="h-3 w-3 text-amber-600" />}
                    </div>
                    <div className="text-[10px] text-slate-600 truncate">
                      {p.isGuest ? 'Guest' : p.email || p.role}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded glass-input text-slate-700">
                    {p.role}
                  </span>
                  {p.isVideoOn && (
                    <Video
                      className="h-3.5 w-3.5 text-emerald-600"
                      aria-label="Camera on"
                    />
                  )}
                  {p.isMuted || p.forceMuted ? (
                    <MicOff
                      className={`h-3.5 w-3.5 ${
                        p.forceMuted ? 'text-rose-600' : 'text-slate-500'
                      }`}
                    />
                  ) : (
                    <Mic
                      className={`h-3.5 w-3.5 ${
                        p.isSpeaking ? 'text-emerald-600' : 'text-slate-800'
                      }`}
                    />
                  )}
                </div>
              </div>

              {isActivePresenter && (
                <div className="mt-1.5 text-[10px] font-medium text-emerald-700 flex items-center gap-1">
                  <Radio className="h-2.5 w-2.5" /> Presenter
                </div>
              )}

              {canManageTarget && (
                <div className="mt-2 pt-2 border-t border-white/30 space-y-1.5">
                  <div className="flex items-center gap-1">
                    <select
                      value={p.role}
                      onChange={(e) => client.setParticipantRole(p.id, e.target.value as Role)}
                      className="flex-1 rounded glass-input px-1.5 py-1 text-[11px] text-slate-900"
                    >
                      {isPrimaryHost && <option value="CO_HOST">Co-Host</option>}
                      <option value="PRESENTER">Presenter</option>
                      <option value="EDITOR">Editor</option>
                      <option value="VIEWER">Viewer</option>
                    </select>

                    <button
                      type="button"
                      onClick={() =>
                        client.sendHostAction('PARTICIPANT_MUTE', {
                          targetUserId: p.id,
                          forceMuted: !p.forceMuted,
                        })
                      }
                      className="px-2 py-1 rounded glass-btn-secondary text-[11px] font-medium text-slate-900 transition"
                    >
                      {p.forceMuted ? 'Unmute' : 'Mute'}
                    </button>

                    {!room.policies.allowSelfUnmute && (
                      <button
                        type="button"
                        onClick={() =>
                          client.sendHostAction('PARTICIPANT_SPEAK_GRANT', {
                            targetUserId: p.id,
                            canSpeak: !p.canSpeak,
                          })
                        }
                        className="px-2 py-1 rounded glass-btn-secondary text-[11px] font-medium text-slate-900 transition"
                      >
                        {p.canSpeak ? 'Mic on' : 'Allow mic'}
                      </button>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {(() => {
                      const canTools = effectiveCanUseTools(room, p);
                      return (
                        <button
                          type="button"
                          onClick={() =>
                            client.sendHostAction('PARTICIPANT_TOOLS_ACCESS', {
                              targetUserId: p.id,
                              allowed: !canTools,
                            })
                          }
                          className={`px-1.5 py-0.5 rounded text-[10px] border flex items-center gap-1 transition ${
                            canTools
                              ? 'glass-btn-primary text-white'
                              : 'border-rose-500/40 bg-rose-500/15 text-rose-800'
                          }`}
                        >
                          <Wrench className="h-2.5 w-2.5" />
                          Tools: {canTools ? 'On' : 'Off'}
                        </button>
                      );
                    })()}

                    <button
                      type="button"
                      onClick={() =>
                        client.sendHostAction('PARTICIPANT_PERMISSIONS', {
                          targetUserId: p.id,
                          canEditDoc: !p.canEditDoc,
                        })
                      }
                      className={`px-1.5 py-0.5 rounded text-[10px] border flex items-center gap-1 transition ${
                        p.canEditDoc
                          ? 'glass-btn-primary text-white'
                          : 'glass-btn-secondary text-slate-700'
                      }`}
                    >
                      <FileText className="h-2.5 w-2.5" />
                      Doc: {p.canEditDoc ? 'Edit' : 'Read'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        client.sendHostAction('PARTICIPANT_PERMISSIONS', {
                          targetUserId: p.id,
                          canEditSlide: !p.canEditSlide,
                        })
                      }
                      className={`px-1.5 py-0.5 rounded text-[10px] border flex items-center gap-1 transition ${
                        p.canEditSlide
                          ? 'glass-btn-primary text-white'
                          : 'glass-btn-secondary text-slate-700'
                      }`}
                    >
                      <Presentation className="h-2.5 w-2.5" />
                      Slides: {p.canEditSlide ? 'Edit' : 'Read'}
                    </button>

                    {!isActivePresenter && (
                      <button
                        type="button"
                        onClick={() =>
                          client.sendHostAction('TRANSFER_PRESENTER', { targetUserId: p.id })
                        }
                        className="px-1.5 py-0.5 rounded glass-btn-secondary text-slate-900 text-[10px] transition"
                      >
                        Presenter
                      </button>
                    )}

                    {isPrimaryHost && (
                      <button
                        type="button"
                        onClick={() =>
                          client.sendHostAction('TRANSFER_HOST', { targetUserId: p.id })
                        }
                        className="px-1.5 py-0.5 rounded glass-btn-secondary text-slate-900 text-[10px] transition"
                      >
                        Make host
                      </button>
                    )}

                    {confirmRemoveId === p.id ? (
                      <div className="ml-auto flex items-center gap-1">
                        <span className="text-[10px] font-medium text-rose-700">Remove?</span>
                        <button
                          type="button"
                          onClick={() => {
                            client.sendHostAction('KICK_PARTICIPANT', { targetUserId: p.id });
                            setConfirmRemoveId(null);
                          }}
                          className="px-1.5 py-0.5 rounded bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-medium transition"
                        >
                          Yes
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRemoveId(null)}
                          className="px-1.5 py-0.5 rounded glass-btn-secondary text-slate-800 text-[10px] transition"
                        >
                          No
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRemoveId(p.id)}
                        className="ml-auto p-1 rounded hover:bg-rose-500/15 text-slate-600 hover:text-rose-700 transition"
                        title="Remove from Meeting"
                        aria-label={`Remove ${p.name} from meeting`}
                      >
                        <UserMinus className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
