import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  FileText,
  Presentation,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { PendingFileChangeMeta, SharedFileEditSettings, WorkspaceTab } from '@/types';

interface ControllerPermissionPopupProps {
  pendingChanges: PendingFileChangeMeta[];
  getShareSettingsForWorkspace: (workspace: WorkspaceTab) => SharedFileEditSettings;
  open: boolean;
  onToggleOpen: (open: boolean) => void;
  onReviewChange: (
    changeId: string,
    decision: 'approve' | 'reject',
    options?: { alwaysAllow?: boolean; alwaysAsk?: boolean }
  ) => void;
  onSetAlwaysAskForAuthor: (authorId: string, workspace: WorkspaceTab) => void;
}

export function ControllerPermissionPopup({
  pendingChanges,
  getShareSettingsForWorkspace,
  open,
  onToggleOpen,
  onReviewChange,
  onSetAlwaysAskForAuthor,
}: ControllerPermissionPopupProps) {
  const [askEveryTimeIds, setAskEveryTimeIds] = useState<Record<string, boolean>>({});

  if (pendingChanges.length === 0) return null;

  if (!open) {
    return createPortal(
      <button
        type="button"
        onClick={() => onToggleOpen(true)}
        className="no-print fixed top-4 right-4 z-[130] rounded-full glass-btn-primary px-4 py-2 text-xs font-semibold text-white shadow-2xl inline-flex items-center gap-2 transition"
      >
        <ShieldCheck className="h-4 w-4" />
        <span>
          {pendingChanges.length} permission{' '}
          {pendingChanges.length === 1 ? 'request' : 'requests'}
        </span>
        <ChevronDown className="h-3.5 w-3.5" />
      </button>,
      document.body
    );
  }

  return createPortal(
    <aside
      role="dialog"
      aria-label="Controller permission requests"
      className="no-print fixed top-4 right-4 z-[130] w-96 max-w-[calc(100vw-2rem)] max-h-[calc(100vh-6rem)] flex flex-col rounded-2xl glass-menu text-slate-900 shadow-2xl overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-white/35 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-7 w-7 rounded-lg glass-btn-primary text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-slate-900 truncate">
              Permission Requests ({pendingChanges.length})
            </h2>
            <p className="text-[10px] text-slate-600">
              Approve to commit &amp; sync to everyone
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Minimize permission popup"
          onClick={() => onToggleOpen(false)}
          className="h-7 w-7 rounded-lg glass-btn-secondary flex items-center justify-center text-slate-700 hover:text-slate-950 shrink-0 transition"
        >
          <ChevronUp className="h-4 w-4" />
        </button>
      </div>

      <div className="overflow-y-auto p-3 space-y-2.5">
        {pendingChanges.map((chg) => {
          const wsAutoApproved =
            getShareSettingsForWorkspace(chg.workspace).autoApprovedEditorIds ?? [];
          const alwaysAskActive =
            askEveryTimeIds[chg.id] ?? !wsAutoApproved.includes(chg.authorId);

          return (
            <div
              key={chg.id}
              className="rounded-xl glass-subpanel p-3 space-y-2.5 text-xs"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 truncate">{chg.authorName}</div>
                  <div className="text-[11px] text-slate-700 mt-0.5 break-words">
                    {chg.summary}
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white/30 text-[10px] font-medium text-slate-800 shrink-0">
                  {chg.workspace === 'doc' ? (
                    <>
                      <FileText className="h-3 w-3" /> Word
                    </>
                  ) : (
                    <>
                      <Presentation className="h-3 w-3" /> Slides
                    </>
                  )}
                </span>
              </div>

              {chg.hasConflict && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[10px] text-amber-950 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-700" />
                  <span>File updated since request — Yjs will merge changes automatically.</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onReviewChange(chg.id, 'approve', { alwaysAsk: alwaysAskActive })
                  }
                  className="py-1.5 px-2.5 rounded-lg glass-btn-primary text-white text-[11px] font-medium inline-flex items-center justify-center gap-1 transition"
                >
                  <Check className="h-3.5 w-3.5" />
                  Approve
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onReviewChange(chg.id, 'reject', { alwaysAsk: alwaysAskActive })
                  }
                  className="py-1.5 px-2.5 rounded-lg border border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-700 text-[11px] font-medium inline-flex items-center justify-center gap-1 transition"
                >
                  <X className="h-3.5 w-3.5" />
                  Reject
                </button>
              </div>

              <button
                type="button"
                aria-pressed={alwaysAskActive}
                onClick={() => {
                  const nextVal = !alwaysAskActive;
                  setAskEveryTimeIds((prev) => ({ ...prev, [chg.id]: nextVal }));
                  if (nextVal) onSetAlwaysAskForAuthor(chg.authorId, chg.workspace);
                }}
                className={`w-full py-1.5 px-2.5 rounded-lg border text-[11px] font-medium inline-flex items-center justify-center gap-1.5 transition ${
                  alwaysAskActive
                    ? 'border-violet-500/45 bg-violet-500/15 text-violet-950'
                    : 'glass-btn-secondary text-slate-700'
                }`}
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[#7c5dfa]" />
                <span>
                  Always Ask Every Time{alwaysAskActive ? ' (On)' : ''}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </aside>,
    document.body
  );
}
