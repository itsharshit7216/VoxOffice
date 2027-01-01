import { useRef, useState } from 'react';
import {
  Check,
  Crown,
  FilePlus2,
  FileText,
  FileUp,
  FolderOpen,
  Lock,
  Pencil,
  Presentation,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState, LoadingSpinner } from '@/components/ui/empty-state';
import type {
  MeetingFileMeta,
  Participant,
  PendingFileChangeMeta,
  PresenterState,
  WorkspaceTab,
} from '@/types';

interface MeetingFilesPanelProps {
  files: MeetingFileMeta[];
  presenter: PresenterState;
  self: Participant;
  canUseTools: boolean;
  isGuest?: boolean;
  docLocked: boolean;
  slidesLocked: boolean;
  pendingChanges: PendingFileChangeMeta[];
  importingWorkspace: WorkspaceTab | null;
  onCreateFile: (workspace: WorkspaceTab, title?: string) => void;
  onOpenFile: (fileId: string) => void;
  onRenameFile: (fileId: string, title: string) => void;
  onDeleteFile: (fileId: string) => void;
  onImportFile: (workspace: WorkspaceTab, file: File) => void;
}

export function MeetingFilesPanel({
  files,
  presenter,
  self,
  canUseTools,
  isGuest = false,
  docLocked,
  slidesLocked,
  pendingChanges,
  importingWorkspace,
  onCreateFile,
  onOpenFile,
  onRenameFile,
  onDeleteFile,
  onImportFile,
}: MeetingFilesPanelProps) {
  const [filter, setFilter] = useState<'all' | WorkspaceTab>('all');
  const [newTitle, setNewTitle] = useState('');
  const [creatingWs, setCreatingWs] = useState<WorkspaceTab | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const docxInputRef = useRef<HTMLInputElement | null>(null);
  const pptxInputRef = useRef<HTMLInputElement | null>(null);

  const isHost = self.role === 'HOST' || self.role === 'CO_HOST';
  const filteredFiles = filter === 'all' ? files : files.filter((f) => f.workspace === filter);

  const isFileOwnerOrController = (f: MeetingFileMeta) =>
    f.controllerId === self.id ||
    (Boolean(self.authUserId) && f.controllerAuthUserId === self.authUserId);

  const isFileOwner = (f: MeetingFileMeta) =>
    f.ownerId === self.id ||
    (Boolean(self.authUserId) && f.ownerAuthUserId === self.authUserId);

  const handleSubmitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!creatingWs) return;
    onCreateFile(creatingWs, newTitle.trim() || undefined);
    setNewTitle('');
    setCreatingWs(null);
  };

  const getAccessLabel = (f: MeetingFileMeta): { label: string; tone: string } => {
    if (isFileOwnerOrController(f)) {
      return {
        label: 'You control',
        tone: 'bg-[#7c5dfa]/15 text-violet-900 border-violet-400/40',
      };
    }
    const settings = f.shareSettings;
    if (!f.controllerId && !f.controllerAuthUserId) {
      return {
        label: 'Open to edit',
        tone: 'bg-emerald-500/15 text-emerald-900 border-emerald-400/40',
      };
    }
    if (
      settings.editMode === 'selected' &&
      !settings.allowedEditorIds.includes(self.id) &&
      (!self.authUserId || !settings.allowedEditorIds.includes(self.authUserId))
    ) {
      return {
        label: 'View only',
        tone: 'bg-slate-500/12 text-slate-700 border-slate-400/35',
      };
    }
    const autoList = settings.autoApprovedEditorIds ?? [];
    const autoOk =
      !settings.requireApproval ||
      autoList.includes(self.id) ||
      (Boolean(self.authUserId) && autoList.includes(self.authUserId));
    if (autoOk) {
      return {
        label: 'Direct edit',
        tone: 'bg-emerald-500/15 text-emerald-900 border-emerald-400/40',
      };
    }
    return {
      label: 'Approval needed',
      tone: 'bg-amber-500/15 text-amber-950 border-amber-400/45',
    };
  };

  const docCount = files.filter((f) => f.workspace === 'doc').length;
  const slidesCount = files.filter((f) => f.workspace === 'slides').length;

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Actions */}
      <div className="p-3 border-b border-white/30 space-y-2">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={isGuest || !canUseTools || (docLocked && !isHost)}
            title={isGuest ? 'Sign in to create saved files' : undefined}
            onClick={() => setCreatingWs((prev) => (prev === 'doc' ? null : 'doc'))}
            className="px-2.5 py-1.5 rounded-lg glass-btn-primary disabled:opacity-45 text-white text-[11px] font-medium inline-flex items-center justify-center gap-1 transition"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            New Word
          </button>
          <button
            type="button"
            disabled={isGuest || !canUseTools || (slidesLocked && !isHost)}
            title={isGuest ? 'Sign in to create saved files' : undefined}
            onClick={() => setCreatingWs((prev) => (prev === 'slides' ? null : 'slides'))}
            className="px-2.5 py-1.5 rounded-lg glass-btn-primary disabled:opacity-45 text-white text-[11px] font-medium inline-flex items-center justify-center gap-1 transition"
          >
            <FilePlus2 className="h-3.5 w-3.5" />
            New PPT
          </button>
        </div>

        <input
          ref={docxInputRef}
          type="file"
          accept=".docx"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onImportFile('doc', file);
          }}
        />
        <input
          ref={pptxInputRef}
          type="file"
          accept=".pptx"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onImportFile('slides', file);
          }}
        />

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            disabled={isGuest || !canUseTools || (docLocked && !isHost) || importingWorkspace !== null}
            title={isGuest ? 'Sign in to import saved files' : undefined}
            onClick={() => docxInputRef.current?.click()}
            className="px-2 py-1.5 rounded-lg glass-btn-secondary disabled:opacity-45 text-slate-900 text-[11px] font-medium inline-flex items-center justify-center gap-1 transition"
          >
            {importingWorkspace === 'doc' ? (
              <LoadingSpinner className="h-3 w-3" />
            ) : (
              <FileUp className="h-3 w-3 text-slate-600" />
            )}
            Import .docx
          </button>
          <button
            type="button"
            disabled={isGuest || !canUseTools || (slidesLocked && !isHost) || importingWorkspace !== null}
            title={isGuest ? 'Sign in to import saved files' : undefined}
            onClick={() => pptxInputRef.current?.click()}
            className="px-2 py-1.5 rounded-lg glass-btn-secondary disabled:opacity-45 text-slate-900 text-[11px] font-medium inline-flex items-center justify-center gap-1 transition"
          >
            {importingWorkspace === 'slides' ? (
              <LoadingSpinner className="h-3 w-3" />
            ) : (
              <FileUp className="h-3 w-3 text-slate-600" />
            )}
            Import .pptx
          </button>
        </div>

        {creatingWs && (
          <form onSubmit={handleSubmitCreate} className="flex items-center gap-1.5 pt-1">
            <input
              autoFocus
              type="text"
              maxLength={100}
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder={creatingWs === 'doc' ? 'Word file name...' : 'PPT deck name...'}
              className="flex-1 min-w-0 glass-input rounded-md px-2 py-1 text-xs text-slate-900 placeholder:text-slate-500"
            />
            <button
              type="submit"
              className="px-2.5 py-1 rounded-md glass-btn-primary text-white text-[11px] font-medium shrink-0"
            >
              Create
            </button>
            <button
              type="button"
              onClick={() => {
                setCreatingWs(null);
                setNewTitle('');
              }}
              className="p-1 rounded-md text-slate-600 hover:text-slate-900"
              aria-label="Cancel"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        )}

        {/* Filter pills */}
        <div className="grid grid-cols-3 gap-1 rounded-lg glass-subpanel p-0.5 text-[11px]">
          {(
            [
              ['all', `All (${files.length})`],
              ['doc', `Word (${docCount})`],
              ['slides', `PPT (${slidesCount})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`py-1 rounded-md font-medium transition ${
                filter === key
                  ? 'glass-btn-primary text-white'
                  : 'text-slate-700 hover:text-slate-950'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* File List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {filteredFiles.length === 0 ? (
          <EmptyState
            icon={FolderOpen}
            title="No files yet"
            description="Create a new Word doc or PPT deck, or import one from your browser."
          />
        ) : (
          filteredFiles.map((file) => {
            const isActive =
              (file.workspace === 'doc' && presenter.activeDocFileId === file.id) ||
              (file.workspace === 'slides' && presenter.activeSlidesFileId === file.id);
            const access = getAccessLabel(file);
            const filePending = pendingChanges.filter((c) => c.fileId === file.id).length;
            const canRename = isHost || isFileOwner(file) || isFileOwnerOrController(file);
            const siblingCount = files.filter((f) => f.workspace === file.workspace).length;
            const canDelete = (isHost || isFileOwner(file)) && siblingCount > 1;
            const isEditingName = editingId === file.id;

            return (
              <div
                key={file.id}
                className={`rounded-xl p-2.5 space-y-2 border transition ${
                  isActive
                    ? 'border-[#7c5dfa]/60 bg-white/30 shadow-sm'
                    : 'glass-subpanel border-white/30 hover:bg-white/25'
                }`}
              >
                <div className="flex items-start gap-2">
                  <div className="h-8 w-8 rounded-lg glass-subpanel flex items-center justify-center shrink-0 text-[#7c5dfa]">
                    {file.workspace === 'doc' ? (
                      <FileText className="h-4 w-4" />
                    ) : (
                      <Presentation className="h-4 w-4" />
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    {isEditingName ? (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (editingTitle.trim()) onRenameFile(file.id, editingTitle.trim());
                          setEditingId(null);
                        }}
                        className="flex items-center gap-1"
                      >
                        <input
                          autoFocus
                          type="text"
                          maxLength={100}
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          className="flex-1 min-w-0 glass-input rounded px-1.5 py-0.5 text-xs text-slate-900"
                        />
                        <button
                          type="submit"
                          className="p-0.5 text-emerald-700 hover:text-emerald-900"
                          aria-label="Save name"
                        >
                          <Check className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="p-0.5 text-slate-600 hover:text-slate-900"
                          aria-label="Cancel rename"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </form>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {file.title}
                        </span>
                        {isActive && (
                          <span className="px-1.5 py-0.2 rounded text-[9px] font-semibold bg-emerald-500/20 text-emerald-900 shrink-0">
                            Active
                          </span>
                        )}
                      </div>
                    )}

                    <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-600">
                      <span className="truncate">
                        {file.workspace === 'doc' ? 'Word' : 'PPT'} · By {file.ownerName}
                      </span>
                      {file.controllerName && (
                        <span className="inline-flex items-center gap-0.5 font-medium text-violet-900">
                          <Crown className="h-2.5 w-2.5 text-[#7c5dfa]" />
                          {file.controllerName}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium ${access.tone}`}
                    >
                      {access.label === 'Approval needed' ? (
                        <ShieldCheck className="h-2.5 w-2.5" />
                      ) : access.label === 'View only' ? (
                        <Lock className="h-2.5 w-2.5" />
                      ) : null}
                      {access.label}
                    </span>
                    {filePending > 0 && isFileOwnerOrController(file) && (
                      <span className="px-1.5 py-0.5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-semibold">
                        {filePending} pending
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {canRename && !isEditingName && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(file.id);
                          setEditingTitle(file.title);
                        }}
                        className="p-1 rounded hover:bg-white/40 text-slate-600 hover:text-slate-900 transition"
                        title="Rename file"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                    )}
                    {canDelete && (
                      <button
                        type="button"
                        onClick={() => onDeleteFile(file.id)}
                        className="p-1 rounded hover:bg-rose-500/15 text-slate-600 hover:text-rose-700 transition"
                        title="Delete file"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!canUseTools}
                      onClick={() => onOpenFile(file.id)}
                      className="px-2.5 py-1 rounded-md glass-btn-secondary disabled:opacity-45 text-[11px] font-medium text-slate-900 transition"
                    >
                      Open
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="p-2.5 border-t border-white/30 text-[10px] text-slate-600 leading-snug">
        {isGuest
          ? 'Guests can open, view, and collaborate on shared files. Sign in to create or import new saved files.'
          : 'Every file you create or import is saved here. Others can open it and request permission from its Controller before committing changes.'}
      </div>
    </div>
  );
}
