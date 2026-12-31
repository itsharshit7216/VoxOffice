import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Plus,
  Presentation,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { EmptyState, LoadingSpinner } from '@/components/ui/empty-state';
import { LoaderOne } from '@/components/ui/loader';
import {
  deleteMeetingRoom,
  deleteWorkspaceFile,
  downloadRoomExport,
  fetchMeetingHistory,
  fetchWorkspaceFiles,
} from '@/services/api';
import { subscribeToSupabaseTables } from '@/services/supabase';
import type { MeetingHistoryEntry, WorkspaceFileEntry } from '@/types';

interface UnifiedHistoryRow extends MeetingHistoryEntry {
  updatedAt: number;
}

export function HistoryPage() {
  const [historyItems, setHistoryItems] = useState<MeetingHistoryEntry[]>([]);
  const [fileItems, setFileItems] = useState<WorkspaceFileEntry[]>([]);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'ENDED'>('ALL');
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [confirmDeleteMeeting, setConfirmDeleteMeeting] = useState<UnifiedHistoryRow | null>(null);
  const [deletingMeetingCode, setDeletingMeetingCode] = useState<string | null>(null);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [hist, files] = await Promise.all([
        fetchMeetingHistory(),
        fetchWorkspaceFiles(),
      ]);
      setHistoryItems(hist);
      setFileItems(files);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to load meeting history.'
      );
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };

  const handleExport = async (code: string, format: 'docx' | 'pptx') => {
    const key = `${code}:${format}`;
    setExportError(null);
    setExportingKey(key);
    try {
      await downloadRoomExport(code, format);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : `Failed to export .${format} file.`
      );
    } finally {
      setExportingKey(null);
    }
  };

  const handleDeleteMeeting = async (item: UnifiedHistoryRow) => {
    setExportError(null);
    setDeletingMeetingCode(item.code);
    try {
      await deleteMeetingRoom(item.code);
      setHistoryItems((prev) => prev.filter((h) => h.roomId !== item.roomId));
      setFileItems((prev) => prev.filter((f) => f.roomId !== item.roomId));
      setConfirmDeleteMeeting(null);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Failed to delete meeting.'
      );
    } finally {
      setDeletingMeetingCode(null);
    }
  };

  const handleDeleteFile = async (roomId: string, fileId: string) => {
    setExportError(null);
    setDeletingFileId(fileId);
    try {
      await deleteWorkspaceFile(fileId);
      setHistoryItems((prev) =>
        prev.map((h) =>
          h.roomId === roomId
            ? { ...h, meetingFiles: (h.meetingFiles ?? []).filter((f) => f.id !== fileId) }
            : h
        )
      );
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Failed to delete file.'
      );
    } finally {
      setDeletingFileId(null);
    }
  };

  useEffect(() => {
    void load();
    return subscribeToSupabaseTables(
      'history-unified-sync',
      ['rooms', 'participants', 'room_documents', 'meeting_files', 'chat_messages', 'audit_logs'],
      () => {
        void load();
      }
    );
  }, []);

  const unifiedRows = useMemo<UnifiedHistoryRow[]>(() => {
    const filesByRoomId = new Map(fileItems.map((f) => [f.roomId, f]));
    const rowsByRoomId = new Map<string, UnifiedHistoryRow>();

    for (const h of historyItems) {
      const matchedFile = filesByRoomId.get(h.roomId);
      rowsByRoomId.set(h.roomId, {
        ...h,
        updatedAt: matchedFile?.updatedAt ?? h.endedAt ?? h.createdAt,
      });
    }

    for (const f of fileItems) {
      if (!rowsByRoomId.has(f.roomId)) {
        rowsByRoomId.set(f.roomId, {
          roomId: f.roomId,
          code: f.code,
          title: f.title,
          agenda: '',
          status: f.status,
          isHost: f.isHost,
          createdAt: f.createdAt,
          endedAt: null,
          participantCount: 0,
          decisions: [],
          auditLogs: [],
          updatedAt: f.updatedAt,
        });
      }
    }

    return Array.from(rowsByRoomId.values()).sort((a, b) => b.createdAt - a.createdAt);
  }, [historyItems, fileItems]);

  const filteredRows = useMemo(() => {
    if (statusFilter === 'ALL') return unifiedRows;
    return unifiedRows.filter((row) => row.status === statusFilter);
  }, [unifiedRows, statusFilter]);

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-transparent overflow-y-auto">
      <header className="glass-bar border-b pl-14 md:pl-6 pr-6 py-4 flex items-center justify-between">
        <h1 className="text-base font-semibold text-slate-900">History</h1>
        <button
          type="button"
          onClick={() => void load()}
          className="text-xs text-slate-600 hover:text-slate-950 font-medium flex items-center gap-1.5 transition"
        >
          {loading ? (
            <LoaderOne size="sm" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-3 w-3" />
          )}
          Refresh
        </button>
      </header>

      <div className="max-w-5xl w-full mx-auto p-6 space-y-6">
        {exportError && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 backdrop-blur-md px-4 py-2.5 text-xs text-rose-800 flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-700" />
              {exportError}
            </span>
            <button
              type="button"
              onClick={() => setExportError(null)}
              className="text-[11px] font-semibold text-rose-700 hover:text-rose-950 transition"
            >
              Dismiss
            </button>
          </div>
        )}

        {loadError && unifiedRows.length > 0 && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/15 backdrop-blur-md px-4 py-2.5 text-xs text-rose-800 flex items-center justify-between gap-3">
            <span className="flex items-center gap-2 font-medium">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-700" />
              {loadError}
            </span>
            <button
              type="button"
              onClick={() => void load()}
              className="shrink-0 px-2.5 py-1 rounded-lg glass-btn-secondary text-[11px] font-medium text-slate-900 transition"
            >
              Retry
            </button>
          </div>
        )}

        {/* Saved Files, Archive & Decisions */}
        <section className="rounded-2xl glass-panel overflow-hidden">
          <div className="px-4 py-3 border-b border-white/30 flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-semibold text-slate-900">
              Saved Files, Archive &amp; Decisions
            </span>
            <div className="flex items-center gap-1.5">
              {(['ALL', 'ACTIVE', 'ENDED'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStatusFilter(tab)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition ${
                    statusFilter === tab
                      ? 'glass-btn-primary text-white'
                      : 'glass-btn-secondary text-slate-700 hover:text-slate-950'
                  }`}
                >
                  {tab === 'ALL' ? 'All' : tab === 'ACTIVE' ? 'Active' : 'Ended'}
                </button>
              ))}
            </div>
          </div>

          {!hasLoaded && loading ? (
            <div
              className="py-12 flex flex-col items-center justify-center gap-3 text-xs text-slate-600"
              role="status"
              aria-live="polite"
            >
              <LoaderOne aria-hidden="true" />
              <span>Loading meeting history...</span>
            </div>
          ) : loadError && unifiedRows.length === 0 ? (
            <EmptyState
              icon={AlertCircle}
              tone="error"
              title="Could not load meeting history"
              description={loadError}
              action={
                <button
                  type="button"
                  onClick={() => void load()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Retry
                </button>
              }
            />
          ) : unifiedRows.length === 0 ? (
            <EmptyState
              icon={Clock}
              title="No meeting history yet"
              description="Meetings you host or join, along with saved documents, decisions, and audit logs, will appear here."
              action={
                <Link
                  to="/"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium transition"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Start a meeting
                </Link>
              }
            />
          ) : filteredRows.length === 0 ? (
            <EmptyState
              icon={Filter}
              title={statusFilter === 'ACTIVE' ? 'No active meetings' : 'No ended meetings'}
              description={`No meetings match the ${statusFilter.toLowerCase()} filter right now.`}
              action={
                <button
                  type="button"
                  onClick={() => setStatusFilter('ALL')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg glass-btn-secondary text-slate-900 text-xs font-medium transition"
                >
                  Show all meetings
                </button>
              }
            />
          ) : (
            <div className="divide-y divide-white/25">
              {filteredRows.map((item) => {
                const open = expandedId === item.roomId;
                return (
                  <div key={item.roomId}>
                    <div
                      onClick={() => setExpandedId(open ? null : item.roomId)}
                      className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-4 hover:bg-white/20 cursor-pointer transition"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        {open ? (
                          <ChevronDown className="h-4 w-4 text-slate-600 shrink-0" />
                        ) : (
                          <ChevronRight className="h-4 w-4 text-slate-600 shrink-0" />
                        )}
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-900 flex flex-wrap items-center gap-2">
                            <span className="truncate">{item.title}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded glass-subpanel text-slate-700">
                              {item.code}
                            </span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${
                                item.status === 'ACTIVE'
                                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800'
                                  : 'glass-subpanel text-slate-600'
                              }`}
                            >
                              {item.status}
                            </span>
                            {item.isHost && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded glass-subpanel text-slate-700">
                                Host
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 mt-0.5">
                            Updated {new Date(item.updatedAt).toLocaleString()} ·{' '}
                            {item.participantCount} members · {item.decisions.length} decisions
                          </div>
                        </div>
                      </div>

                      <div
                        className="flex items-center gap-2 shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={exportingKey === `${item.code}:docx`}
                          onClick={() => void handleExport(item.code, 'docx')}
                          className="px-2.5 py-1.5 rounded-lg glass-btn-secondary disabled:opacity-55 text-xs text-slate-900 font-medium flex items-center gap-1.5 transition"
                        >
                          {exportingKey === `${item.code}:docx` ? (
                            <LoadingSpinner className="h-3.5 w-3.5 text-slate-700" />
                          ) : (
                            <FileText className="h-3.5 w-3.5 text-slate-600" />
                          )}
                          .docx
                          {exportingKey !== `${item.code}:docx` && (
                            <Download className="h-3 w-3 text-slate-600" />
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={exportingKey === `${item.code}:pptx`}
                          onClick={() => void handleExport(item.code, 'pptx')}
                          className="px-2.5 py-1.5 rounded-lg glass-btn-secondary disabled:opacity-55 text-xs text-slate-900 font-medium flex items-center gap-1.5 transition"
                        >
                          {exportingKey === `${item.code}:pptx` ? (
                            <LoadingSpinner className="h-3.5 w-3.5 text-slate-700" />
                          ) : (
                            <Presentation className="h-3.5 w-3.5 text-slate-600" />
                          )}
                          .pptx
                          {exportingKey !== `${item.code}:pptx` && (
                            <Download className="h-3 w-3 text-slate-600" />
                          )}
                        </button>

                        {item.status === 'ACTIVE' && (
                          <Link
                            to={`/room/${item.code}`}
                            className="px-2.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium flex items-center gap-1 transition"
                          >
                            Open
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        )}

                        {item.isHost && (
                          <button
                            type="button"
                            disabled={deletingMeetingCode === item.code}
                            onClick={() => setConfirmDeleteMeeting(item)}
                            title="Delete meeting"
                            aria-label={`Delete meeting ${item.title}`}
                            className="p-1.5 rounded-lg glass-btn-secondary disabled:opacity-50 text-slate-600 hover:bg-rose-500/15 hover:text-rose-700 hover:border-rose-400/40 transition"
                          >
                            {deletingMeetingCode === item.code ? (
                              <LoadingSpinner className="h-3.5 w-3.5" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>

                    {open && (
                      <div className="px-11 pb-4 pt-2 space-y-4 border-t border-white/30 bg-white/[0.04]">
                        {/* Saved files in this meeting */}
                        <div className="space-y-1.5 pt-2">
                          <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
                            <FileText className="h-3.5 w-3.5 text-[#7c5dfa]" />
                            Saved files ({item.meetingFiles?.length ?? 0})
                          </div>
                          {!item.meetingFiles || item.meetingFiles.length === 0 ? (
                            <div className="rounded-lg glass-subpanel px-3 py-2 text-[11px] text-slate-600">
                              No individual saved files found for this meeting.
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                              {item.meetingFiles.map((file) => {
                                const busy = deletingFileId === file.id;
                                return (
                                  <div
                                    key={file.id}
                                    className="rounded-lg glass-subpanel px-3 py-2 flex items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      {file.workspace === 'slides' ? (
                                        <Presentation className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                                      ) : (
                                        <FileText className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                                      )}
                                      <div className="min-w-0">
                                        <div className="font-medium text-slate-900 truncate">
                                          {file.title}
                                        </div>
                                        <div className="text-[10px] text-slate-600 truncate">
                                          {file.workspace === 'slides' ? 'PPT' : 'Word'} · By{' '}
                                          {file.ownerName} ·{' '}
                                          {new Date(file.updatedAt).toLocaleDateString()}
                                        </div>
                                      </div>
                                    </div>
                                    {file.canDelete && (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => void handleDeleteFile(item.roomId, file.id)}
                                        aria-label={`Delete file ${file.title}`}
                                        title="Delete file"
                                        className="p-1.5 rounded-md hover:bg-rose-500/15 text-slate-600 hover:text-rose-700 disabled:opacity-50 transition shrink-0"
                                      >
                                        {busy ? (
                                          <LoadingSpinner className="h-3.5 w-3.5" />
                                        ) : (
                                          <Trash2 className="h-3.5 w-3.5" />
                                        )}
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                          <div className="space-y-1.5">
                            <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
                              <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" />
                              Official decisions ({item.decisions.length})
                            </div>
                            {item.decisions.length === 0 ? (
                              <div className="rounded-lg glass-subpanel px-3 py-2 text-[11px] text-slate-600">
                                No decisions pinned in this meeting.
                              </div>
                            ) : (
                              item.decisions.map((d) => (
                                <div
                                  key={d.id}
                                  className="rounded-lg border border-emerald-500/35 bg-emerald-500/12 backdrop-blur-md p-2.5 text-xs text-slate-900"
                                >
                                  <div className="text-[10px] font-medium text-emerald-800 mb-0.5">
                                    {d.senderName}
                                  </div>
                                  {d.content}
                                </div>
                              ))
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-[11px] font-semibold text-slate-700">
                              Host audit log
                            </div>
                            {item.auditLogs.length === 0 ? (
                              <div className="rounded-lg glass-subpanel px-3 py-2 text-[11px] text-slate-600">
                                No host events recorded.
                              </div>
                            ) : (
                              <div className="max-h-40 overflow-y-auto space-y-1">
                                {item.auditLogs.map((log) => (
                                  <div
                                    key={log.id}
                                    className="text-[11px] border-l border-white/40 pl-2.5 py-0.5"
                                  >
                                    <span className="text-slate-900 font-medium">
                                      {log.action.replace(/_/g, ' ')}
                                    </span>{' '}
                                    <span className="text-slate-600">
                                      — {log.actorName} {log.details ? `(${log.details})` : ''}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Confirm delete meeting modal */}
      {confirmDeleteMeeting && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/25 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Delete meeting confirmation"
        >
          <div className="w-full max-w-md rounded-2xl glass-panel p-5 space-y-4 shadow-xl">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-slate-900">Delete meeting permanently?</h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                This will permanently erase{' '}
                <strong className="text-slate-900">{confirmDeleteMeeting.title}</strong> (
                <span className="font-mono">{confirmDeleteMeeting.code}</span>), along with all
                saved Word/PPT files, chat decisions, audit logs, and exported archives. This action
                cannot be undone.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingMeetingCode !== null}
                onClick={() => setConfirmDeleteMeeting(null)}
                className="px-3 py-1.5 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingMeetingCode !== null}
                onClick={() => void handleDeleteMeeting(confirmDeleteMeeting)}
                className="px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-55 text-white text-xs font-medium inline-flex items-center gap-1.5 transition"
              >
                {deletingMeetingCode !== null ? (
                  <>
                    <LoadingSpinner className="h-3.5 w-3.5" /> Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" /> Delete meeting
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
