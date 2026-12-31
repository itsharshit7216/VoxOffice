import { Check, Lock, RefreshCw, Send, ShieldCheck, X } from 'lucide-react';
import type { PendingFileChangeMeta } from '@/types';

interface PendingChangesBannerProps {
  isController: boolean;
  canEdit: boolean;
  canPropose: boolean;
  isLocalDraft: boolean;
  hasLocalChanges: boolean;
  hasRemoteUpdates: boolean;
  draftSummary: string;
  onChangeDraftSummary: (val: string) => void;
  onRequestPermission: () => void;
  onDiscardDraft: () => void;
  onSyncLatest: () => void;
  pendingChanges: PendingFileChangeMeta[];
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
  lockedLabel: string;
  controllerName?: string;
  selfId: string;
}

export function PendingChangesBanner({
  isController,
  canEdit,
  canPropose,
  isLocalDraft,
  hasLocalChanges,
  hasRemoteUpdates,
  draftSummary,
  onChangeDraftSummary,
  onRequestPermission,
  onDiscardDraft,
  onSyncLatest,
  pendingChanges,
  onReviewChange,
  lockedLabel,
  controllerName,
  selfId,
}: PendingChangesBannerProps) {
  const myPendingCount = pendingChanges.filter((c) => c.authorId === selfId).length;

  if (canPropose) {
    return (
      <div className="no-print border-b border-violet-400/45 bg-violet-500/12 backdrop-blur-md px-4 py-2 flex flex-wrap items-center gap-2 text-xs text-slate-900">
        <span className="inline-flex items-center gap-1.5 font-semibold text-violet-900 shrink-0">
          <ShieldCheck className="h-3.5 w-3.5 text-[#7c5dfa]" />
          {hasLocalChanges ? 'Local changes only' : 'Local workspace'}
        </span>
        <span className="text-[11px] text-slate-700 hidden sm:inline shrink-0">
          Visible only to you until {controllerName || 'the Controller'} approves.
          {myPendingCount > 0 && (
            <strong className="ml-1.5 text-violet-900">({myPendingCount} pending)</strong>
          )}
        </span>

        {hasRemoteUpdates && (
          <button
            type="button"
            onClick={onSyncLatest}
            className="px-2.5 py-1 rounded-md border border-amber-500/45 bg-amber-500/20 hover:bg-amber-500/30 text-amber-950 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition"
            title="Pull latest updates from Controller (resets unsaved local edits)"
          >
            <RefreshCw className="h-3 w-3" />
            Sync latest
          </button>
        )}

        <input
          type="text"
          maxLength={140}
          value={draftSummary}
          onChange={(e) => onChangeDraftSummary(e.target.value)}
          placeholder="Describe your changes..."
          className="flex-1 min-w-[160px] glass-input rounded-md px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-500"
        />

        <button
          type="button"
          disabled={!isLocalDraft || !hasLocalChanges}
          onClick={onRequestPermission}
          title={
            hasLocalChanges
              ? 'Send your local changes to the Controller for approval'
              : 'Make a local change in the file first, then request permission'
          }
          className="px-3 py-1 rounded-md glass-btn-primary disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition"
        >
          <Send className="h-3 w-3" />
          Request Permission
        </button>

        {hasLocalChanges && (
          <button
            type="button"
            onClick={onDiscardDraft}
            className="px-2.5 py-1 rounded-md glass-btn-secondary text-slate-800 text-xs font-medium shrink-0 transition"
          >
            Discard
          </button>
        )}
      </div>
    );
  }

  if (isController && pendingChanges.length > 0) {
    return (
      <div className="no-print border-b border-amber-400/50 bg-amber-500/15 backdrop-blur-md px-4 py-2 space-y-1.5">
        <div className="text-[11px] font-semibold text-amber-950">
          Pending permission requests ({pendingChanges.length})
        </div>
        <div className="flex flex-wrap gap-2">
          {pendingChanges.map((chg) => (
            <div
              key={chg.id}
              className="rounded-lg glass-panel px-2.5 py-1.5 flex items-center gap-2 text-xs"
            >
              <div className="min-w-0 max-w-[240px]">
                <span className="font-semibold text-slate-900">{chg.authorName}: </span>
                <span className="text-slate-700 truncate">{chg.summary}</span>
              </div>
              <button
                type="button"
                onClick={() => onReviewChange(chg.id, 'approve', { alwaysAsk: false })}
                className="px-2 py-0.5 rounded glass-btn-primary text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition"
              >
                <Check className="h-3 w-3" /> Approve
              </button>
              <button
                type="button"
                onClick={() => onReviewChange(chg.id, 'reject', { alwaysAsk: false })}
                className="px-2 py-0.5 rounded border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition"
              >
                <X className="h-3 w-3" /> Reject
              </button>
              <button
                type="button"
                onClick={() => onReviewChange(chg.id, 'approve', { alwaysAsk: true })}
                className="px-2 py-0.5 rounded glass-btn-secondary text-slate-900 text-[11px] font-medium shrink-0 transition"
                title="Approve once and keep asking every time"
              >
                Always Ask
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!canEdit) {
    return (
      <div className="no-print border-b glass-bar px-4 py-1.5 flex items-center gap-2 text-xs text-slate-800">
        <Lock className="h-3.5 w-3.5 text-slate-600" />
        {lockedLabel}
      </div>
    );
  }

  return null;
}
