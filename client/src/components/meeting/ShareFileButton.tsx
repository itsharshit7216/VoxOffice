import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AppWindow,
  Check,
  ChevronDown,
  EyeOff,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type { Participant, PendingFileChangeMeta, SharedFileEditSettings } from '@/types';

interface ShareFileButtonProps {
  isSharing: boolean;
  shareTitle: string;
  controllerLockedBy?: string;
  shareSettings: SharedFileEditSettings;
  participants: Participant[];
  selfId: string;
  pendingChanges: PendingFileChangeMeta[];
  onShare: () => void;
  onStopShare: () => void;
  onUpdateSettings: (next: SharedFileEditSettings) => void;
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
}

export function ShareFileButton({
  isSharing,
  shareTitle,
  controllerLockedBy,
  shareSettings,
  participants,
  selfId,
  pendingChanges,
  onShare,
  onStopShare,
  onUpdateSettings,
  onReviewChange,
}: ShareFileButtonProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const repositionMenu = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const menuWidth = Math.min(320, window.innerWidth - 16);
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.right - menuWidth));
    const top = Math.min(window.innerHeight - 80, rect.bottom + 6);
    setMenuPos({ top, left });
  }, []);

  useEffect(() => {
    if (!isSharing) setMenuOpen(false);
  }, [isSharing]);

  useEffect(() => {
    if (!menuOpen) return;
    repositionMenu();

    const onMouseDown = (evt: MouseEvent) => {
      const target = evt.target as Node;
      if (
        !wrapRef.current?.contains(target) &&
        !menuRef.current?.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', repositionMenu);
    window.addEventListener('scroll', repositionMenu, true);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', repositionMenu);
      window.removeEventListener('scroll', repositionMenu, true);
    };
  }, [menuOpen, repositionMenu]);

  const otherParticipants = participants.filter((p) => p.id !== selfId && p.online);
  const autoApprovedIds = shareSettings.autoApprovedEditorIds ?? [];

  const toggleAllowedUser = (userId: string) => {
    const exists = shareSettings.allowedEditorIds.includes(userId);
    const allowedEditorIds = exists
      ? shareSettings.allowedEditorIds.filter((id) => id !== userId)
      : [...shareSettings.allowedEditorIds, userId];
    onUpdateSettings({ ...shareSettings, allowedEditorIds });
  };

  const isUserAutoApproved = (p: Participant): boolean =>
    !shareSettings.requireApproval ||
    autoApprovedIds.includes(p.id) ||
    (Boolean(p.authUserId) && autoApprovedIds.includes(p.authUserId));

  const setAutoApprovedUser = (target: Participant, noPermissionNeeded: boolean) => {
    // Compute each eligible user's current effective state so flipping one user
    // from "No approval" to "Ask every time" preserves everyone else's choice.
    const nextAutoSet = new Set<string>();
    for (const p of eligibleForBypass) {
      const currentlyDirect = p.id === target.id ? noPermissionNeeded : isUserAutoApproved(p);
      if (currentlyDirect) nextAutoSet.add(p.id);
    }

    const everyoneDirect =
      eligibleForBypass.length > 0 &&
      eligibleForBypass.every((p) => nextAutoSet.has(p.id));

    onUpdateSettings({
      ...shareSettings,
      requireApproval: !everyoneDirect,
      autoApprovedEditorIds: Array.from(nextAutoSet),
    });
  };

  const setAllApprovalMode = (askEveryTime: boolean) => {
    onUpdateSettings({
      ...shareSettings,
      requireApproval: askEveryTime,
      autoApprovedEditorIds: askEveryTime ? [] : eligibleForBypass.map((p) => p.id),
    });
  };

  const eligibleForBypass =
    shareSettings.editMode === 'selected'
      ? otherParticipants.filter((p) => shareSettings.allowedEditorIds.includes(p.id))
      : otherParticipants;

  if (!isSharing) {
    if (controllerLockedBy) {
      return (
        <span
          title={`${controllerLockedBy} is the Controller for this meeting`}
          className="px-2.5 py-1 rounded-md glass-subpanel text-[11px] font-medium text-slate-700 inline-flex items-center gap-1.5 shrink-0"
        >
          <ShieldCheck className="h-3.5 w-3.5 text-[#7c5dfa]" />
          Controller: {controllerLockedBy}
        </span>
      );
    }
    return (
      <button
        type="button"
        onClick={onShare}
        title={shareTitle}
        className="px-2.5 py-1 rounded-md glass-btn-secondary text-xs font-medium text-slate-900 flex items-center gap-1.5 transition"
      >
        <AppWindow className="h-3.5 w-3.5" />
        Share window
      </button>
    );
  }

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={menuOpen}
        aria-haspopup="dialog"
        onClick={() => setMenuOpen((prev) => !prev)}
        title="Sharing to all participants — click for settings & stop option"
        className="px-2.5 py-1 rounded-md glass-btn-primary text-xs font-medium text-white flex items-center gap-1.5 transition"
      >
        <AppWindow className="h-3.5 w-3.5" />
        <span>Showing to all</span>
        {pendingChanges.length > 0 && (
          <span className="px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-amber-400 text-slate-950">
            {pendingChanges.length}
          </span>
        )}
        <ChevronDown className="h-3 w-3 opacity-85" />
      </button>

      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            role="dialog"
            aria-label="Share settings"
            style={{ top: menuPos.top, left: menuPos.left }}
            className="fixed z-[120] w-80 max-w-[calc(100vw-1rem)] max-h-[calc(100vh-5rem)] overflow-y-auto rounded-2xl glass-menu p-3 space-y-3 text-xs text-slate-900 shadow-2xl"
          >
            {/* Edit Permissions */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <Users className="h-3.5 w-3.5 text-slate-600" />
                Who can edit this file
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg glass-subpanel p-0.5">
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...shareSettings, editMode: 'all' })}
                  className={`py-1 rounded-md text-[11px] font-medium transition ${
                    shareSettings.editMode === 'all'
                      ? 'glass-btn-primary text-white'
                      : 'text-slate-700 hover:text-slate-950'
                  }`}
                >
                  All users
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateSettings({ ...shareSettings, editMode: 'selected' })}
                  className={`py-1 rounded-md text-[11px] font-medium transition ${
                    shareSettings.editMode === 'selected'
                      ? 'glass-btn-primary text-white'
                      : 'text-slate-700 hover:text-slate-950'
                  }`}
                >
                  Selected users
                </button>
              </div>

              {shareSettings.editMode === 'selected' && (
                <div className="max-h-32 overflow-y-auto space-y-1 rounded-lg glass-subpanel p-2">
                  {otherParticipants.length === 0 ? (
                    <p className="text-[11px] text-slate-600 text-center py-1">
                      No other participants yet.
                    </p>
                  ) : (
                    otherParticipants.map((p) => {
                      const checked = shareSettings.allowedEditorIds.includes(p.id);
                      return (
                        <label
                          key={p.id}
                          className="flex items-center justify-between gap-2 px-1.5 py-1 rounded hover:bg-white/30 cursor-pointer"
                        >
                          <span className="truncate text-[11px] font-medium text-slate-900">
                            {p.name}
                          </span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAllowedUser(p.id)}
                            className="h-3.5 w-3.5 accent-[#7c5dfa] rounded shrink-0"
                          />
                        </label>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Commit Approval Mode (per user radio controls) */}
            <div className="space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                <ShieldCheck className="h-3.5 w-3.5 text-[#7c5dfa] shrink-0" />
                <span>Commit approval</span>
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg glass-subpanel p-0.5">
                <button
                  type="button"
                  onClick={() => setAllApprovalMode(false)}
                  className={`py-1 rounded-md text-[11px] font-medium transition ${
                    !shareSettings.requireApproval
                      ? 'glass-btn-primary text-white'
                      : 'text-slate-700 hover:text-slate-950'
                  }`}
                >
                  All: No approval
                </button>
                <button
                  type="button"
                  onClick={() => setAllApprovalMode(true)}
                  className={`py-1 rounded-md text-[11px] font-medium transition ${
                    shareSettings.requireApproval && autoApprovedIds.length === 0
                      ? 'glass-btn-primary text-white'
                      : 'text-slate-700 hover:text-slate-950'
                  }`}
                >
                  All: Ask every time
                </button>
              </div>
              <p className="text-[10px] text-slate-600 leading-snug">
                Choose per person whether their commits apply immediately or wait for your approval.
              </p>

              {eligibleForBypass.length === 0 ? (
                <div className="rounded-lg glass-subpanel px-2.5 py-2 text-[11px] text-slate-600 text-center">
                  {shareSettings.editMode === 'selected'
                    ? 'Select at least one editor above to set commit approval.'
                    : 'No other participants in this meeting yet.'}
                </div>
              ) : (
                <div className="max-h-44 overflow-y-auto space-y-1.5 rounded-lg glass-subpanel p-2">
                  {eligibleForBypass.map((p) => {
                    const noPermissionNeeded = isUserAutoApproved(p);
                    return (
                      <div
                        key={p.id}
                        className="rounded-lg bg-white/15 px-2 py-1.5 space-y-1"
                      >
                        <div className="truncate text-[11px] font-semibold text-slate-900">
                          {p.name}
                        </div>
                        <div className="flex items-center gap-3 text-[10px] text-slate-800">
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="radio"
                              name={`commit-approval-${p.id}`}
                              checked={noPermissionNeeded}
                              onChange={() => setAutoApprovedUser(p, true)}
                              className="h-3 w-3 accent-[#7c5dfa]"
                            />
                            <span>No approval needed</span>
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="radio"
                              name={`commit-approval-${p.id}`}
                              checked={!noPermissionNeeded}
                              onChange={() => setAutoApprovedUser(p, false)}
                              className="h-3 w-3 accent-[#7c5dfa]"
                            />
                            <span>Ask every time</span>
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Pending Approvals */}
            {pendingChanges.length > 0 && (
              <div className="space-y-1.5 border-t border-white/35 pt-2.5">
                <div className="text-[11px] font-semibold text-slate-800">
                  Pending changes ({pendingChanges.length})
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1.5">
                  {pendingChanges.map((chg) => (
                    <div
                      key={chg.id}
                      className="rounded-lg glass-subpanel p-2 space-y-1.5 text-[11px]"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 truncate">{chg.authorName}</div>
                        <div className="text-slate-600 break-words">{chg.summary}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onReviewChange(chg.id, 'approve', { alwaysAllow: false })}
                          className="flex-1 py-1 rounded-md glass-btn-primary text-white text-[10px] font-medium flex items-center justify-center gap-1 transition"
                          title="Approve this commit only"
                        >
                          <Check className="h-3 w-3" /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => onReviewChange(chg.id, 'approve', { alwaysAsk: true })}
                          className="flex-1 py-1 rounded-md glass-btn-secondary text-slate-900 text-[10px] font-medium transition"
                          title="Approve and always ask this user every time"
                        >
                          Always Ask
                        </button>
                        <button
                          type="button"
                          onClick={() => onReviewChange(chg.id, 'reject', { alwaysAsk: true })}
                          className="px-2 py-1 rounded-md border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 text-[10px] font-medium flex items-center justify-center transition"
                          title="Reject change"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Actions */}
            <div className="border-t border-white/35 pt-2 space-y-0.5">
              <button
                type="button"
                onClick={() => {
                  onShare();
                  setMenuOpen(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-left font-medium text-slate-900 hover:bg-white/45 flex items-center gap-2 transition"
              >
                <RefreshCw className="h-3.5 w-3.5 text-slate-700" />
                <span>Re-sync everyone</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onStopShare();
                  setMenuOpen(false);
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-left font-medium text-rose-700 hover:bg-rose-500/15 flex items-center gap-2 transition"
              >
                <EyeOff className="h-3.5 w-3.5 text-rose-600" />
                <span>Stop showing</span>
              </button>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
