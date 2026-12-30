import { useEffect, useState } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { LoaderOne } from '@/components/ui/loader';
import { fetchSystemTelemetry } from '@/services/api';
import { subscribeToSupabaseTables } from '@/services/supabase';
import type { SystemTelemetry } from '@/types';

export function ArchitecturePage() {
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setTelemetry(await fetchSystemTelemetry());
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to fetch live server telemetry.'
      );
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };

  useEffect(() => {
    void load();
    return subscribeToSupabaseTables('telemetry-sync', ['rooms', 'participants'], () => {
      void load();
    });
  }, []);

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-transparent overflow-y-auto">
      <header className="glass-bar border-b pl-14 md:pl-6 pr-6 py-4 flex items-center justify-between">
        <h1 className="text-base font-semibold text-slate-900">System Design &amp; Architecture</h1>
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
          Refresh telemetry
        </button>
      </header>

      <div className="max-w-5xl w-full mx-auto p-6 space-y-6">
        {loadError && (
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

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3" aria-busy={!hasLoaded && loading}>
          <div className="rounded-2xl glass-panel p-4">
            <div className="text-[11px] text-slate-600">Runtime</div>
            {!hasLoaded && loading ? (
              <div className="mt-2.5">
                <LoaderOne size="sm" aria-hidden="true" />
              </div>
            ) : (
              <div className="mt-1 text-sm font-mono font-semibold text-slate-900">
                {telemetry?.nodeVersion ?? (loadError ? 'Unavailable' : '—')}
              </div>
            )}
          </div>
          <div className="rounded-2xl glass-panel p-4">
            <div className="text-[11px] text-slate-600">Active rooms / WS</div>
            {!hasLoaded && loading ? (
              <div className="mt-2.5">
                <LoaderOne size="sm" aria-hidden="true" />
              </div>
            ) : (
              <div className="mt-1 text-sm font-mono font-semibold text-slate-900">
                {telemetry
                  ? `${telemetry.activeMemoryRooms} rooms / ${telemetry.connectedWebSockets} ws`
                  : loadError
                    ? 'Unavailable'
                    : '—'}
              </div>
            )}
          </div>
          <div className="rounded-2xl glass-panel p-4">
            <div className="text-[11px] text-slate-600">Profiles / Rooms</div>
            {!hasLoaded && loading ? (
              <div className="mt-2.5">
                <LoaderOne size="sm" aria-hidden="true" />
              </div>
            ) : (
              <div className="mt-1 text-sm font-mono font-semibold text-slate-900">
                {telemetry
                  ? `${telemetry.usersCount} users / ${telemetry.totalRoomsCount} rooms`
                  : loadError
                    ? 'Unavailable'
                    : '—'}
              </div>
            )}
          </div>
          <div className="rounded-2xl glass-panel p-4">
            <div className="text-[11px] text-slate-600">Database</div>
            {!hasLoaded && loading ? (
              <div className="mt-2.5">
                <LoaderOne size="sm" aria-hidden="true" />
              </div>
            ) : (
              <>
                <div className="mt-1 text-sm font-mono font-semibold text-emerald-700">
                  {telemetry?.projectRef ? `Supabase (${telemetry.projectRef})` : 'Supabase PG 17'}
                </div>
                {telemetry?.supabaseConnected !== undefined && (
                  <div className="mt-0.5 text-[10px] font-mono text-slate-600">
                    {telemetry.supabaseConnected
                      ? `Connected · ${telemetry.supabaseLatencyMs ?? 0}ms`
                      : 'Reconnecting...'}
                  </div>
                )}
                {telemetry?.redisMode && (
                  <div className="mt-1 text-[10px] font-mono text-slate-600">
                    Redis:{' '}
                    {telemetry.redisConnected
                      ? `Connected · ${telemetry.redisLatencyMs ?? 0}ms`
                      : telemetry.redisMode === 'memory-fallback'
                        ? 'Memory fallback'
                        : 'Reconnecting...'}
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        <div className="rounded-2xl glass-panel p-6">
          <div className="text-xs font-semibold text-slate-900 mb-4">
            Full-Stack Real-Time Architecture + Supabase
          </div>
          <svg viewBox="0 0 920 340" className="w-full h-auto">
            <rect
              x="20"
              y="24"
              width="250"
              height="290"
              rx="10"
              fill="rgba(255,255,255,0.20)"
              stroke="rgba(255,255,255,0.55)"
            />
            <text x="40" y="52" fill="#14112b" fontSize="13" fontWeight="600">
              Chromium Client (React)
            </text>
            <rect x="38" y="72" width="214" height="48" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="50" y="94" fill="#14112b" fontSize="11" fontWeight="500">
              VoiceEngine (WebRTC + WebAudio)
            </text>
            <text x="50" y="110" fill="#4c456e" fontSize="10">
              AnalyserNode VAD &amp; Host Ducking
            </text>

            <rect x="38" y="132" width="214" height="48" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="50" y="154" fill="#14112b" fontSize="11" fontWeight="500">
              TipTap 3 + Yjs Doc (0x00 / 0x01)
            </text>
            <text x="50" y="170" fill="#4c456e" fontSize="10">
              ProseMirror CRDT + Live Carets
            </text>

            <rect x="38" y="192" width="214" height="48" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="50" y="214" fill="#14112b" fontSize="11" fontWeight="500">
              16:9 Slide Canvas (0x02 / 0x03)
            </text>
            <text x="50" y="230" fill="#4c456e" fontSize="10">
              Y.Map Elements + Laser Awareness
            </text>

            <rect x="38" y="252" width="214" height="44" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="50" y="278" fill="#14112b" fontSize="11" fontWeight="500">
              Supabase JS Auth + Router
            </text>

            <rect
              x="340"
              y="24"
              width="250"
              height="290"
              rx="10"
              fill="rgba(255,255,255,0.20)"
              stroke="rgba(255,255,255,0.55)"
            />
            <text x="360" y="52" fill="#14112b" fontSize="13" fontWeight="600">
              Node.js Server (:4000)
            </text>

            <rect x="358" y="72" width="214" height="60" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="370" y="94" fill="#14112b" fontSize="11" fontWeight="500">
              Multiplexed WS Gateway (/ws)
            </text>
            <text x="370" y="110" fill="#4c456e" fontSize="10">
              Binary Yjs Sync + JSON Signaling
            </text>
            <text x="370" y="123" fill="#4c456e" fontSize="10">
              Server-Enforced CRDT RBAC Guard
            </text>

            <rect x="358" y="144" width="214" height="54" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="370" y="166" fill="#14112b" fontSize="11" fontWeight="500">
              Express REST + JWKS Auth
            </text>
            <text x="370" y="182" fill="#4c456e" fontSize="10">
              Supabase getClaims() Verification
            </text>

            <rect x="358" y="210" width="214" height="86" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="370" y="232" fill="#14112b" fontSize="11" fontWeight="500">
              Office OpenXML Engines
            </text>
            <text x="370" y="249" fill="#4c456e" fontSize="10">
              .docx: mammoth + docx Packer
            </text>
            <text x="370" y="264" fill="#4c456e" fontSize="10">
              .pptx: JSZip XML + PptxGenJS
            </text>
            <text x="370" y="279" fill="#4c456e" fontSize="10">
              Archives to Storage on End
            </text>

            <rect
              x="660"
              y="24"
              width="240"
              height="290"
              rx="10"
              fill="rgba(167,139,250,0.16)"
              stroke="rgba(255,255,255,0.55)"
            />
            <text x="680" y="52" fill="#5b21b6" fontSize="13" fontWeight="600">
              Supabase Platform
            </text>

            <rect x="678" y="76" width="204" height="44" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="690" y="102" fill="#14112b" fontSize="11">
              Auth (auth.users + JWKS)
            </text>

            <rect x="678" y="132" width="204" height="44" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="690" y="158" fill="#14112b" fontSize="11">
              Postgres 17 + RLS Policies
            </text>

            <rect x="678" y="188" width="204" height="44" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="690" y="214" fill="#14112b" fontSize="11">
              room_documents &amp; host_presets
            </text>

            <rect x="678" y="244" width="204" height="44" rx="6" fill="rgba(255,255,255,0.28)" stroke="rgba(255,255,255,0.55)" />
            <text x="690" y="270" fill="#14112b" fontSize="11">
              Storage (room-exports bucket)
            </text>

            <line x1="270" y1="102" x2="340" y2="102" stroke="#7c5dfa" strokeWidth="1.5" />
            <line x1="270" y1="170" x2="340" y2="170" stroke="#7c5dfa" strokeWidth="1.5" />
            <line x1="590" y1="150" x2="660" y2="150" stroke="#7c5dfa" strokeWidth="1.5" />
            <line x1="590" y1="210" x2="660" y2="210" stroke="#7c5dfa" strokeWidth="1.5" />
          </svg>
        </div>
      </div>
    </div>
  );
}
