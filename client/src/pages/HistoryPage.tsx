import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BookmarkCheck,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Presentation,
  RefreshCw,
} from 'lucide-react';
import {
  fetchMeetingHistory,
  fetchWorkspaceFiles,
  getExportDocxWithAuthUrl,
  getExportPptxWithAuthUrl,
} from '@/services/api';
import { getSupabaseAccessToken, subscribeToSupabaseTables } from '@/services/supabase';
import type { MeetingHistoryEntry, WorkspaceFileEntry } from '@/types';

interface UnifiedHistoryRow extends MeetingHistoryEntry {
  updatedAt: number;
}

export function HistoryPage() {
  const [historyItems, setHistoryItems] = useState<MeetingHistoryEntry[]>([]);
  const [fileItems, setFileItems] = useState<WorkspaceFileEntry[]>([]);
  const [accessToken, setAccessToken] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'ENDED'>('ALL');
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const [hist, files, tok] = await Promise.all([
        fetchMeetingHistory(),
        fetchWorkspaceFiles(),
        getSupabaseAccessToken(),
      ]);
      setHistoryItems(hist);
      setFileItems(files);
      setAccessToken(tok || '');
    } catch {
      // ignore background refresh error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    return subscribeToSupabaseTables(
      'history-unified-sync',
      ['rooms', 'participants', 'room_documents', 'chat_messages', 'audit_logs'],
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
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </header>

      <div className="max-w-5xl w-full mx-auto p-6 space-y-6">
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

          {filteredRows.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-600">
              No meeting history or saved documents recorded yet.
            </div>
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
                        <a
                          href={getExportDocxWithAuthUrl(item.code, accessToken)}
                          download
                          className="px-2.5 py-1.5 rounded-lg glass-btn-secondary text-xs text-slate-900 font-medium flex items-center gap-1.5 transition"
                        >
                          <FileText className="h-3.5 w-3.5 text-slate-600" />
                          .docx
                          <Download className="h-3 w-3 text-slate-600" />
                        </a>

                        <a
                          href={getExportPptxWithAuthUrl(item.code, accessToken)}
                          download
                          className="px-2.5 py-1.5 rounded-lg glass-btn-secondary text-xs text-slate-900 font-medium flex items-center gap-1.5 transition"
                        >
                          <Presentation className="h-3.5 w-3.5 text-slate-600" />
                          .pptx
                          <Download className="h-3 w-3 text-slate-600" />
                        </a>

                        {item.status === 'ACTIVE' && (
                          <Link
                            to={`/room/${item.code}`}
                            className="px-2.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium flex items-center gap-1 transition"
                          >
                            Open
                            <ExternalLink className="h-3 w-3" />
                          </Link>
                        )}
                      </div>
                    </div>

                    {open && (
                      <div className="px-11 pb-4 pt-2 grid grid-cols-1 md:grid-cols-2 gap-4 border-t border-white/30 bg-white/[0.04]">
                        <div className="space-y-1.5 pt-2">
                          <div className="text-[11px] font-semibold text-slate-700 flex items-center gap-1">
                            <BookmarkCheck className="h-3.5 w-3.5 text-emerald-600" />
                            Official decisions ({item.decisions.length})
                          </div>
                          {item.decisions.length === 0 ? (
                            <p className="text-xs text-slate-600">No decisions pinned.</p>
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

                        <div className="space-y-1.5 pt-2">
                          <div className="text-[11px] font-semibold text-slate-700">
                            Host audit log
                          </div>
                          {item.auditLogs.length === 0 ? (
                            <p className="text-xs text-slate-600">No host events recorded.</p>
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
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
