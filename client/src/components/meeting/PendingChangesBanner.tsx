import { Check, Lock, Send, ShieldCheck, X } from 'lucide-react';
import type { PendingFileChangeMeta } from '@/types';

interface PendingChangesBannerProps {
  isSharer: boolean;
  canEdit: boolean;
  canPropose: boolean;
  isDrafting: boolean;
  draftSummary: string;
  onChangeDraftSummary: (val: string) => void;
  onStartDraft: () => void;
  onSubmitDraft: () => void;
  onDiscardDraft: () => void;
  pendingChanges: PendingFileChangeMeta[];
  onReviewChange: (changeId: string, decision: 'approve' | 'reject', alwaysAllow?: boolean) => void;
  lockedLabel: string;
  selfId: string;
}

export function PendingChangesBanner({
  isSharer,
  canEdit,
  canPropose,
  isDrafting,
  draftSummary,
  onChangeDraftSummary,
  onStartDraft,
  onSubmitDraft,
  onDiscardDraft,
  pendingChanges,
  onReviewChange,
  lockedLabel,
  selfId,
}: PendingChangesBannerProps) {
  const myPendingCount = pendingChanges.filter((c) => c.authorId === selfId).length;

  if (isDrafting) {
    return (
      <div className="no-print border-b border-violet-400/45 bg-violet-500/12 backdrop-blur-md px-4 py-2 flex flex-wrap items-center gap-2 text-xs text-slate-900">
        <span className="inline-flex items-center gap-1.5 font-semibold text-violet-900 shrink-0">
          <ShieldCheck className="h-3.5 w-3.5 text-[#7c5dfa]" />
          Draft mode
        </span>
        <span className="text-[11px] text-slate-700 hidden sm:inline shrink-0">
          Changes apply to everyone only after the sharer approves.
        </span>
        <input
          type="text"
          maxLength={140}
          value={draftSummary}
          onChange={(e) => onChangeDraftSummary(e.target.value)}
          placeholder="Short note describing your changes..."
          className="flex-1 min-w-[160px] glass-input rounded-md px-2.5 py-1 text-xs text-slate-900 placeholder:text-slate-500"
        />
        <button
          type="button"
          onClick={onSubmitDraft}
          className="px-3 py-1 rounded-md glass-btn-primary text-white text-xs font-medium inline-flex items-center gap-1.5 shrink-0 transition"
        >
          <Send className="h-3 w-3" />
          Submit for approval
        </button>
        <button
          type="button"
          onClick={onDiscardDraft}
          className="px-2.5 py-1 rounded-md glass-btn-secondary text-slate-800 text-xs font-medium shrink-0 transition"
        >
          Discard
        </button>
      </div>
    );
  }

  if (isSharer && pendingChanges.length > 0) {
    return (
      <div className="no-print border-b border-amber-400/50 bg-amber-500/15 backdrop-blur-md px-4 py-2 space-y-1.5">
        <div className="text-[11px] font-semibold text-amber-950">
          Pending change approvals ({pendingChanges.length})
        </div>
        <div className="flex flex-wrap gap-2">
          {pendingChanges.map((chg) => (
            <div
              key={chg.id}
              className="rounded-lg glass-panel px-2.5 py-1.5 flex items-center gap-2.5 text-xs"
            >
              <div className="min-w-0 max-w-[260px]">
                <span className="font-semibold text-slate-900">{chg.authorName}: </span>
                <span className="text-slate-700 truncate">{chg.summary}</span>
              </div>
              <button
                type="button"
                onClick={() => onReviewChange(chg.id, 'approve', false)}
                className="px-2 py-0.5 rounded glass-btn-primary text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition"
                title="Approve this commit only"
              >
                <Check className="h-3 w-3" /> Approve
              </button>
              <button
                type="button"
                onClick={() => onReviewChange(chg.id, 'approve', true)}
                className="px-2 py-0.5 rounded glass-btn-secondary text-slate-900 text-[11px] font-medium shrink-0 transition"
                title="Approve and don't ask this user again"
              >
                Always allow
              </button>
              <button
                type="button"
                onClick={() => onReviewChange(chg.id, 'reject', false)}
                className="px-2 py-0.5 rounded border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 transition"
              >
                <X className="h-3 w-3" /> Reject
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!canEdit && canPropose) {
    return (
      <div className="no-print border-b glass-bar px-4 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-800">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-3.5 w-3.5 text-[#7c5dfa] shrink-0" />
          <span>
            Approval required — submit your edits for the sharer to apply them.
            {myPendingCount > 0 && (
              <span className="ml-2 font-semibold text-violet-800">
                ({myPendingCount} pending)
              </span>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={onStartDraft}
          className="px-2.5 py-1 rounded-md glass-btn-primary text-white text-[11px] font-medium shrink-0 transition"
        >
          Propose change
        </button>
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
