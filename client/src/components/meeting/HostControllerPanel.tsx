import { useEffect, useState } from 'react';
import {
  Check,
  Clock,
  Compass,
  FileLock2,
  Hand,
  History,
  Lock,
  Mic,
  MicOff,
  Power,
  Presentation,
  Unlock,
  UserCheck,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { effectiveCanUseTools } from '@/lib/permissions';
import type { RoomRealtimeClient } from '@/services/roomClient';
import type { Participant, RoomSnapshot } from '@/types';

interface HostControllerPanelProps {
  client: RoomRealtimeClient;
  room: RoomSnapshot;
  self: Participant;
}

export function HostControllerPanel({ client, room, self }: HostControllerPanelProps) {
  const isHost = self.role === 'HOST';
  const isController = self.role === 'HOST' || self.role === 'CO_HOST';

  const [editTitle, setEditTitle] = useState(room.title);
  const [editAgenda, setEditAgenda] = useState(room.agenda);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!room.policies.scheduledEndAt) return;
    setNowMs(Date.now());
    const t = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [room.policies.scheduledEndAt]);

  const scheduledEndAt = room.policies.scheduledEndAt ?? null;
  const remainingSec = scheduledEndAt ? Math.max(0, Math.ceil((scheduledEndAt - nowMs) / 1000)) : null;
  const formattedRemaining =
    remainingSec !== null
      ? `${String(Math.floor(remainingSec / 3600)).padStart(2, '0')}:${String(
          Math.floor((remainingSec % 3600) / 60)
        ).padStart(2, '0')}:${String(remainingSec % 60).padStart(2, '0')}`
      : null;

  const manageableMembers = room.participants.filter((p) => p.online && p.role !== 'HOST');
  const myToolsAllowed = effectiveCanUseTools(room, self);

  const raisedHands = room.participants
    .filter((p) => p.online && p.handRaised)
    .sort((a, b) => (a.handRaisedAt ?? 0) - (b.handRaisedAt ?? 0));

  const PolicySwitch = ({
    label,
    checked,
    icon,
    onChange,
  }: {
    label: string;
    checked: boolean;
    icon: React.ReactNode;
    onChange: (next: boolean) => void;
  }) => (
    <label className="flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg glass-subpanel cursor-pointer hover:bg-white/20 transition">
      <div className="flex items-center gap-2 text-xs text-slate-900">
        <span className="text-slate-600">{icon}</span>
        <span>{label}</span>
      </div>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="h-3.5 w-3.5 accent-[#7c5dfa] rounded shrink-0"
      />
    </label>
  );

  if (!isController) {
    return (
      <div className="p-3.5 space-y-4 overflow-y-auto h-full text-xs">
        <div className="rounded-xl glass-subpanel p-3 space-y-2">
          <div className="font-semibold text-slate-900">Room policies</div>
          <div className="flex justify-between text-slate-600">
            <span>Admission</span>
            <span className="font-medium text-slate-900">
              {room.policies.isLocked
                ? 'Locked'
                : room.policies.waitingRoomEnabled
                  ? 'Waiting room'
                  : 'Open'}
            </span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Self-unmute</span>
            <span className="font-medium text-slate-900">
              {room.policies.allowSelfUnmute ? 'Allowed' : 'Host approval'}
            </span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Word (.docx)</span>
            <span className="font-medium text-slate-900">
              {room.policies.docLocked ? 'Locked' : 'Editable'}
            </span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Slides (.pptx)</span>
            <span className="font-medium text-slate-900">
              {room.policies.slidesLocked ? 'Locked' : 'Editable'}
            </span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Tools (Word &amp; PPT)</span>
            <span className="font-medium text-slate-900">
              {myToolsAllowed ? 'Allowed' : 'Restricted by host'}
            </span>
          </div>
          <div className="flex justify-between text-slate-600">
            <span>Meeting end time</span>
            <span className="font-medium text-slate-900">
              {formattedRemaining ? `Ends in ${formattedRemaining}` : 'Till ended'}
            </span>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-slate-600 flex items-center gap-1.5">
            <History className="h-3 w-3 text-slate-500" />
            Audit log
          </div>
          {room.auditLogs.length === 0 ? (
            <div className="text-[11px] text-slate-600 rounded-lg glass-subpanel px-3 py-2">
              No host events recorded yet.
            </div>
          ) : (
            room.auditLogs.slice(0, 12).map((log) => (
              <div key={log.id} className="text-[11px] border-l border-white/40 pl-2.5 py-0.5">
                <div className="font-medium text-slate-900">{log.action.replace(/_/g, ' ')}</div>
                <div className="text-slate-600">
                  {log.actorName} {log.details ? `· ${log.details}` : ''}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="p-3.5 space-y-4 overflow-y-auto h-full">
      {/* Waiting Room */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-900">
          <span className="flex items-center gap-1.5">
            <UserCheck className="h-3.5 w-3.5 text-slate-600" />
            Waiting room ({room.waitingRoom.length})
          </span>
          {room.waitingRoom.length > 0 && (
            <button
              type="button"
              onClick={() => client.sendHostAction('ADMIT_ALL_WAITING')}
              className="text-[11px] font-medium text-emerald-700 hover:text-emerald-900"
            >
              Admit all
            </button>
          )}
        </div>
        {room.waitingRoom.length === 0 ? (
          <div className="text-[11px] text-slate-600 rounded-lg glass-subpanel px-3 py-2.5 flex items-center gap-2">
            <UserCheck className="h-3.5 w-3.5 text-slate-500 shrink-0" />
            <span>No one waiting right now.</span>
          </div>
        ) : (
          <div className="space-y-1.5">
            {room.waitingRoom.map((w) => (
              <div
                key={w.id}
                className="p-2 rounded-lg glass-subpanel flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-900 truncate">{w.name}</div>
                  <div className="text-[10px] text-slate-600 truncate">{w.email}</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      client.sendHostAction('ADMIT_WAITING', { waitId: w.id, role: 'EDITOR' })
                    }
                    className="px-2 py-1 rounded glass-btn-primary text-white text-[11px] font-medium flex items-center gap-1 transition"
                    title="Admit as Editor"
                  >
                    <Check className="h-3 w-3" /> Editor
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      client.sendHostAction('ADMIT_WAITING', { waitId: w.id, role: 'VIEWER' })
                    }
                    className="px-2 py-1 rounded glass-btn-secondary text-slate-900 text-[11px] transition"
                  >
                    Viewer
                  </button>
                  <button
                    type="button"
                    onClick={() => client.sendHostAction('DENY_WAITING', { waitId: w.id })}
                    className="p-1 rounded glass-btn-secondary text-slate-600 hover:bg-rose-500/15 hover:text-rose-700 transition"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Raised Hands */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
          <Hand className="h-3.5 w-3.5 text-slate-600" />
          Speaker queue ({raisedHands.length})
        </div>
        {raisedHands.length === 0 ? (
          <div className="text-[11px] text-slate-600 rounded-lg glass-subpanel px-3 py-2.5 flex items-center gap-2">
            <Hand className="h-3.5 w-3.5 text-slate-500 shrink-0" />
            <span>No raised hands.</span>
          </div>
        ) : (
          <div className="space-y-1.5">
            {raisedHands.map((p, idx) => (
              <div
                key={p.id}
                className="p-2 rounded-lg glass-subpanel flex items-center justify-between gap-2"
              >
                <div className="text-xs font-medium text-slate-900 truncate">
                  #{idx + 1} {p.name}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      client.sendHostAction('APPROVE_HAND', { targetUserId: p.id })
                    }
                    className="px-2 py-1 rounded glass-btn-primary text-white text-[11px] font-medium flex items-center gap-1 transition"
                  >
                    <Mic className="h-3 w-3" /> Grant mic
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      client.sendHostAction('DISMISS_HAND', { targetUserId: p.id })
                    }
                    className="p-1 rounded glass-btn-secondary text-slate-600 hover:text-slate-950 transition"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Quick Actions */}
      <div className="grid grid-cols-3 gap-1.5">
        <button
          type="button"
          onClick={() => client.sendHostAction('MUTE_ALL')}
          className="py-2 px-2 rounded-lg glass-btn-secondary text-slate-900 text-[11px] font-medium flex items-center justify-center gap-1 transition"
        >
          <MicOff className="h-3.5 w-3.5 text-slate-600" /> Mute all
        </button>
        <button
          type="button"
          onClick={() => client.updatePolicies({ isLocked: !room.policies.isLocked })}
          className={`py-2 px-2 rounded-lg border text-[11px] font-medium flex items-center justify-center gap-1 transition ${
            room.policies.isLocked
              ? 'border-rose-500/45 bg-rose-500/18 text-rose-900 hover:bg-rose-500/25'
              : 'glass-btn-secondary text-slate-900'
          }`}
        >
          {room.policies.isLocked ? (
            <>
              <Unlock className="h-3.5 w-3.5" /> Unlock
            </>
          ) : (
            <>
              <Lock className="h-3.5 w-3.5 text-slate-600" /> Lock
            </>
          )}
        </button>
        <button
          type="button"
          onClick={() => client.sendHostAction('FORCE_SYNC_ALL')}
          className="py-2 px-2 rounded-lg glass-btn-secondary text-slate-900 text-[11px] font-medium flex items-center justify-center gap-1 transition"
        >
          <Compass className="h-3.5 w-3.5 text-slate-600" /> Sync
        </button>
      </div>

      {/* Removed / Banned Users */}
      {room.policies.bannedUserIds && room.policies.bannedUserIds.length > 0 && (
        <div className="rounded-xl glass-subpanel p-3 space-y-2">
          <div className="text-xs font-semibold text-slate-900">
            Removed users ({room.policies.bannedUserIds.length})
          </div>
          <div className="space-y-1.5">
            {room.policies.bannedUserIds.map((uid) => (
              <div
                key={uid}
                className="flex items-center justify-between gap-2 rounded-lg bg-white/15 px-2.5 py-1.5 text-[11px]"
              >
                <span className="font-mono text-slate-700 truncate">{uid.slice(0, 12)}…</span>
                <button
                  type="button"
                  onClick={() => client.sendHostAction('UNBAN_USER', { authUserId: uid })}
                  className="px-2 py-0.5 rounded glass-btn-secondary text-[10px] font-medium text-slate-900 shrink-0"
                >
                  Allow back
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Meeting End Time Authorization */}
      <div className="rounded-xl glass-subpanel p-3 space-y-2">
        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-900">
          <span className="flex items-center gap-1.5">
            <Clock className="h-3.5 w-3.5 text-slate-600" />
            Meeting End Time
          </span>
          <span className="text-[10px] font-mono text-slate-600">
            {formattedRemaining ? `Ends in ${formattedRemaining}` : 'No limit'}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              { value: null, label: 'Till end' },
              { value: 1, label: '1 hr' },
              { value: 2, label: '2 hr' },
              { value: 3, label: '3 hr' },
            ] as const
          ).map((opt) => {
            const active = (room.policies.durationHours ?? null) === opt.value;
            return (
              <button
                key={String(opt.value)}
                type="button"
                onClick={() =>
                  client.sendHostAction('SET_MEETING_DURATION', {
                    durationHours: opt.value,
                  })
                }
                className={`py-1.5 rounded-lg text-[11px] font-medium border transition ${
                  active
                    ? 'glass-btn-primary text-white'
                    : 'glass-btn-secondary text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Tools Access Authorizations */}
      <div className="rounded-xl glass-subpanel p-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
          <Wrench className="h-3.5 w-3.5 text-slate-600" />
          Tools Permission (Word &amp; PPT)
        </div>
        <PolicySwitch
          label="Allow members to use tools"
          checked={room.policies.allowParticipantTools !== false}
          icon={<Wrench className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ allowParticipantTools: v })}
        />
        {manageableMembers.length === 0 ? (
          <div className="text-[11px] text-slate-600 rounded-lg bg-white/10 px-2.5 py-2">
            No other participants yet.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
            {manageableMembers.map((member) => {
              const allowed = effectiveCanUseTools(room, member);
              return (
                <div
                  key={member.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-white/15 px-2.5 py-1.5 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 truncate">{member.name}</div>
                    <div className="text-[10px] text-slate-600">{member.role}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      client.sendHostAction('PARTICIPANT_TOOLS_ACCESS', {
                        targetUserId: member.id,
                        allowed: !allowed,
                      })
                    }
                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium border shrink-0 transition ${
                      allowed
                        ? 'glass-btn-primary text-white'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-800 hover:bg-rose-500/25'
                    }`}
                  >
                    {allowed ? 'Allowed' : 'Blocked'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Governance Policies */}
      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-slate-900">Policies</div>
        <PolicySwitch
          label="Waiting room"
          checked={room.policies.waitingRoomEnabled}
          icon={<UserCheck className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ waitingRoomEnabled: v })}
        />
        <PolicySwitch
          label="Lock room entry"
          checked={room.policies.isLocked}
          icon={<Lock className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ isLocked: v })}
        />
        <PolicySwitch
          label="Allow self-unmute"
          checked={room.policies.allowSelfUnmute}
          icon={<Mic className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ allowSelfUnmute: v })}
        />
        <PolicySwitch
          label="Lock Word (.docx)"
          checked={room.policies.docLocked}
          icon={<FileLock2 className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ docLocked: v })}
        />
        <PolicySwitch
          label="Lock Slides (.pptx)"
          checked={room.policies.slidesLocked}
          icon={<Presentation className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ slidesLocked: v })}
        />
        <PolicySwitch
          label="Lock free-roam view"
          checked={room.policies.lockFreeRoam}
          icon={<Compass className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ lockFreeRoam: v })}
        />
        <PolicySwitch
          label="Priority audio ducking"
          checked={room.policies.priorityAudioDucking}
          icon={<Volume2 className="h-3.5 w-3.5" />}
          onChange={(v) => client.updatePolicies({ priorityAudioDucking: v })}
        />
      </div>

      {/* Metadata */}
      <div className="rounded-xl glass-subpanel p-2.5 space-y-2">
        <div className="text-[11px] font-semibold text-slate-700">Meeting info</div>
        <input
          type="text"
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          className="w-full rounded glass-input px-2 py-1 text-xs text-slate-900"
        />
        <textarea
          rows={2}
          value={editAgenda}
          onChange={(e) => setEditAgenda(e.target.value)}
          placeholder="Agenda..."
          className="w-full rounded glass-input px-2 py-1 text-xs text-slate-900 placeholder:text-slate-500 resize-none"
        />
        <button
          type="button"
          onClick={() =>
            client.sendHostAction('UPDATE_MEETING_INFO', {
              title: editTitle,
              agenda: editAgenda,
            })
          }
          className="w-full py-1 rounded glass-btn-primary text-xs font-medium text-white transition"
        >
          Update
        </button>
      </div>

      {/* Audit Log */}
      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
          <History className="h-3.5 w-3.5 text-slate-600" /> Audit log
        </div>
        {room.auditLogs.length === 0 ? (
          <div className="text-[11px] text-slate-600 rounded-lg glass-subpanel px-3 py-2.5 flex items-center gap-2">
            <History className="h-3.5 w-3.5 text-slate-500 shrink-0" />
            <span>No host events recorded yet.</span>
          </div>
        ) : (
          <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
            {room.auditLogs.map((log) => (
              <div key={log.id} className="text-[11px] border-l border-white/40 pl-2 py-0.5">
                <div className="font-medium text-slate-900">{log.action.replace(/_/g, ' ')}</div>
                <div className="text-slate-600">
                  {log.actorName} {log.details ? `· ${log.details}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {isHost && (
        <div className="pt-2 border-t border-white/30">
          {!confirmEnd ? (
            <button
              type="button"
              onClick={() => setConfirmEnd(true)}
              className="w-full py-2 rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 backdrop-blur-md text-rose-700 text-xs font-medium flex items-center justify-center gap-1.5 transition"
            >
              <Power className="h-3.5 w-3.5" /> End meeting
            </button>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => client.sendHostAction('END_MEETING')}
                className="flex-1 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition"
              >
                Confirm end
              </button>
              <button
                type="button"
                onClick={() => setConfirmEnd(false)}
                className="flex-1 py-1.5 rounded-lg glass-btn-secondary text-slate-900 text-xs transition"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
