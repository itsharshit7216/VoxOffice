import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Mic, Play, Plus, RefreshCw, SlidersHorizontal, Trash2 } from 'lucide-react';
import { MicErrorBanner } from '@/components/meeting/MicErrorBanner';
import { EmptyState, LoadingSpinner } from '@/components/ui/empty-state';
import { LoaderOne } from '@/components/ui/loader';
import {
  createHostPreset,
  createMeetingRoom,
  deleteHostPreset,
  deleteUserAccount,
  fetchCurrentUser,
  fetchHostPresets,
  updateProfilePreferences,
} from '@/services/api';
import { getAudioPreferences, saveAudioPreferences } from '@/services/audioPrefs';
import {
  acquireMicrophoneStream,
  describeMicrophoneError,
  listAudioDevices,
  queryMicPermission,
  type AudioDeviceOption,
  type MicPermissionState,
} from '@/services/micCapture';
import { subscribeToSupabaseTables } from '@/services/supabase';
import type { HostPreset, RoomPolicies, RoomSnapshot, WorkspaceTab } from '@/types';

interface SystemPageProps {
  userEmail?: string;
  onAccountDeleted?: () => void;
  onEnteredRoom: (session: {
    token: string;
    participantId: string;
    room: RoomSnapshot;
  }) => void;
}

const DEFAULT_POLICIES: RoomPolicies = {
  waitingRoomEnabled: true,
  isLocked: false,
  allowSelfUnmute: true,
  docLocked: false,
  slidesLocked: false,
  lockFreeRoam: false,
  priorityAudioDucking: true,
};

export function SystemPage({ userEmail = '', onAccountDeleted, onEnteredRoom }: SystemPageProps) {
  // Audio & Controls state
  const [prefs, setPrefs] = useState(getAudioPreferences);
  const [devices, setDevices] = useState<AudioDeviceOption[]>([]);
  const [loadingDevices, setLoadingDevices] = useState(true);
  const [permission, setPermission] = useState<MicPermissionState>('unknown');
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [saved, setSaved] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);

  // Host Presets state
  const [presets, setPresets] = useState<HostPreset[]>([]);
  const [loadingPresets, setLoadingPresets] = useState(true);
  const [presetsLoaded, setPresetsLoaded] = useState(false);
  const [presetsLoadError, setPresetsLoadError] = useState<string | null>(null);
  const [launchingPresetId, setLaunchingPresetId] = useState<string | null>(null);
  const [deletingPresetId, setDeletingPresetId] = useState<string | null>(null);
  const [presetName, setPresetName] = useState('');
  const [workspace, setWorkspace] = useState<WorkspaceTab>('slides');
  const [policies, setPolicies] = useState<RoomPolicies>(DEFAULT_POLICIES);
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetError, setPresetError] = useState<string | null>(null);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteAccountError, setDeleteAccountError] = useState<string | null>(null);

  const stopMicTest = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (ctxRef.current) {
      void ctxRef.current.close().catch(() => {});
      ctxRef.current = null;
    }
    setTesting(false);
    setLevel(0);
  };

  const loadPresets = async () => {
    setLoadingPresets(true);
    setPresetsLoadError(null);
    try {
      setPresets(await fetchHostPresets());
    } catch (err) {
      setPresetsLoadError(
        err instanceof Error ? err.message : 'Unable to load saved host presets.'
      );
    } finally {
      setLoadingPresets(false);
      setPresetsLoaded(true);
    }
  };

  useEffect(() => {
    setLoadingDevices(true);
    void listAudioDevices()
      .then(({ inputs }) => setDevices(inputs))
      .finally(() => setLoadingDevices(false));
    void queryMicPermission().then(setPermission);
    void loadPresets();

    const unsubProfiles = subscribeToSupabaseTables('system-profile-sync', ['profiles'], () => {
      void fetchCurrentUser().then((u) => {
        if (!u) return;
        saveAudioPreferences({
          defaultMicDeviceId: u.defaultMicDeviceId ?? '',
          joinMuted: u.joinMuted ?? true,
          pushToTalk: u.pushToTalk ?? true,
        });
        setPrefs(getAudioPreferences());
      });
    });

    const unsubPresets = subscribeToSupabaseTables('system-presets-sync', ['host_presets'], () => {
      void loadPresets();
    });

    return () => {
      unsubProfiles();
      unsubPresets();
      stopMicTest();
    };
  }, []);

  const toggleMicTest = async () => {
    if (testing) {
      stopMicTest();
      return;
    }
    setMicError(null);
    try {
      const { stream, usedFallbackDefault } = await acquireMicrophoneStream(
        prefs.defaultMicDeviceId
      );
      if (usedFallbackDefault) {
        setPrefs((p) => {
          const updated = { ...p, defaultMicDeviceId: '' };
          saveAudioPreferences(updated);
          return updated;
        });
      }
      streamRef.current = stream;
      setPermission('granted');

      const { inputs } = await listAudioDevices();
      setDevices(inputs);

      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new Ctx();
      ctxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);

      const bins = new Uint8Array(analyser.frequencyBinCount);
      setTesting(true);
      timerRef.current = window.setInterval(() => {
        analyser.getByteFrequencyData(bins);
        let sum = 0;
        for (let i = 0; i < bins.length; i += 1) sum += bins[i];
        const avg = sum / bins.length;
        setLevel(Math.min(100, Math.round((avg / 75) * 100)));
      }, 60);
    } catch (err) {
      const detail = describeMicrophoneError(err);
      if (detail.isPermissionDenied) {
        setPermission('denied');
      }
      setMicError(detail.message);
    }
  };

  const handleSavePrefs = async () => {
    setSavingPrefs(true);
    saveAudioPreferences(prefs);
    try {
      await updateProfilePreferences({
        defaultMicDeviceId: prefs.defaultMicDeviceId,
        joinMuted: prefs.joinMuted,
        pushToTalk: prefs.pushToTalk,
      });
    } catch {
      // Local preferences remain saved even if offline
    } finally {
      setSavingPrefs(false);
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1800);
    }
  };

  const handleCreatePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetName.trim()) return;
    setPresetError(null);
    setSavingPreset(true);
    try {
      const created = await createHostPreset({
        name: presetName.trim(),
        initialWorkspace: workspace,
        policies,
      });
      setPresets((prev) => [created, ...prev]);
      setPresetName('');
      setPolicies(DEFAULT_POLICIES);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Failed to save preset');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleLaunchPreset = async (pr: HostPreset) => {
    setPresetError(null);
    setLaunchingPresetId(pr.id);
    try {
      const created = await createMeetingRoom({
        title: pr.name,
        initialWorkspace: pr.initialWorkspace,
        policies: pr.policies,
      });
      onEnteredRoom(created);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Failed to launch preset room');
    } finally {
      setLaunchingPresetId(null);
    }
  };

  const handleDeletePreset = async (id: string) => {
    setPresetError(null);
    setDeletingPresetId(id);
    try {
      await deleteHostPreset(id);
      setPresets((prev) => prev.filter((p) => p.id !== id));
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Failed to delete preset');
    } finally {
      setDeletingPresetId(null);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteAccountError(null);
    setDeletingAccount(true);
    try {
      await deleteUserAccount(confirmEmail);
      setDeleteModalOpen(false);
      onAccountDeleted?.();
    } catch (err) {
      setDeleteAccountError(
        err instanceof Error ? err.message : 'Unable to delete account.'
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  const togglePolicy = (key: keyof RoomPolicies) =>
    setPolicies((p) => ({ ...p, [key]: !p[key] }));

  const permissionLabel =
    permission === 'granted'
      ? 'Enabled'
      : permission === 'denied'
        ? 'Blocked'
        : permission === 'prompt'
          ? 'Ask on test'
          : 'Unchecked';

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-transparent overflow-y-auto">
      <header className="glass-bar border-b pl-14 md:pl-6 pr-6 py-4 flex items-center justify-between gap-4">
        <h1 className="text-base font-semibold text-slate-900">System</h1>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
            permission === 'granted'
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-800 backdrop-blur-md'
              : permission === 'denied'
                ? 'border-rose-500/40 bg-rose-500/15 text-rose-700 backdrop-blur-md'
                : 'glass-subpanel text-slate-700'
          }`}
        >
          Mic permission: {permissionLabel}
        </span>
      </header>

      <div className="max-w-5xl w-full mx-auto p-6 space-y-6">
        {/* Audio & Controls Section */}
        <section
          id="audio"
          className="rounded-2xl glass-panel overflow-hidden"
        >
          <div className="px-5 py-3 border-b border-white/30 flex items-center justify-between">
            <h2 className="text-xs font-semibold text-slate-900">Audio &amp; Controls</h2>
            <span className="text-[11px] text-slate-600">Synced to your profile</span>
          </div>

          <div className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Default microphone
                </label>
                <select
                  value={prefs.defaultMicDeviceId}
                  onChange={(e) =>
                    setPrefs((p) => ({ ...p, defaultMicDeviceId: e.target.value }))
                  }
                  disabled={loadingDevices}
                  className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 disabled:opacity-60 transition"
                >
                  <option value="">
                    {loadingDevices ? 'Detecting microphones...' : 'System default'}
                  </option>
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label}
                    </option>
                  ))}
                </select>
                {!loadingDevices && devices.length === 0 && (
                  <p className="mt-1 text-[11px] text-slate-600">
                    No microphones detected yet. Using system default.
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-700">Input level test</span>
                  <button
                    type="button"
                    onClick={() => void toggleMicTest()}
                    className="px-3 py-1 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900 flex items-center gap-1.5 transition"
                  >
                    <Mic className="h-3.5 w-3.5" />
                    {testing ? 'Stop test' : 'Test microphone'}
                  </button>
                </div>
                <div className="h-2 w-full rounded-full glass-subpanel overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-75"
                    style={{ width: `${level}%` }}
                  />
                </div>
              </div>
            </div>

            {micError && (
              <MicErrorBanner message={micError} onRetry={() => void toggleMicTest()} />
            )}

            <div className="pt-3 border-t border-white/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex flex-wrap gap-6 text-xs text-slate-900">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.joinMuted}
                    onChange={(e) => setPrefs((p) => ({ ...p, joinMuted: e.target.checked }))}
                    className="h-4 w-4 accent-[#7c5dfa] rounded"
                  />
                  <span>Join meetings muted by default</span>
                </label>
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.pushToTalk}
                    onChange={(e) => setPrefs((p) => ({ ...p, pushToTalk: e.target.checked }))}
                    className="h-4 w-4 accent-[#7c5dfa] rounded"
                  />
                  <span>Enable Spacebar Push-to-Talk</span>
                </label>
              </div>

              <button
                type="button"
                disabled={savingPrefs}
                onClick={() => void handleSavePrefs()}
                className="shrink-0 px-4 py-2 rounded-lg glass-btn-primary disabled:opacity-60 text-white text-xs font-medium flex items-center justify-center gap-1.5 transition"
              >
                {saved ? (
                  <>
                    <Check className="h-3.5 w-3.5" /> Saved to Supabase
                  </>
                ) : savingPrefs ? (
                  <>
                    <LoadingSpinner className="h-3.5 w-3.5" /> Saving...
                  </>
                ) : (
                  'Save preferences'
                )}
              </button>
            </div>
          </div>
        </section>

        {/* Host Presets Section */}
        <section id="presets" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form
            onSubmit={handleCreatePreset}
            className="lg:col-span-5 rounded-2xl glass-panel p-5 space-y-4"
          >
            <div className="text-xs font-semibold text-slate-900">New host preset</div>
            {presetError && <p className="text-xs font-medium text-rose-600">{presetError}</p>}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Name</label>
              <input
                type="text"
                required
                placeholder="e.g. Executive Boardroom"
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 placeholder:text-slate-500 transition"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Default workspace
              </label>
              <select
                value={workspace}
                onChange={(e) => setWorkspace(e.target.value as WorkspaceTab)}
                className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900 transition"
              >
                <option value="slides">Slides (.pptx)</option>
                <option value="doc">Word (.docx)</option>
              </select>
            </div>

            <div className="space-y-2 pt-1 text-xs text-slate-900">
              {(
                [
                  ['waitingRoomEnabled', 'Waiting room'],
                  ['allowSelfUnmute', 'Allow self-unmute'],
                  ['docLocked', 'Lock Word (.docx)'],
                  ['slidesLocked', 'Lock Slides (.pptx)'],
                  ['lockFreeRoam', 'Lock free-roam view'],
                  ['priorityAudioDucking', 'Priority audio ducking'],
                ] as const
              ).map(([k, label]) => (
                <label key={k} className="flex items-center justify-between cursor-pointer">
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={policies[k]}
                    onChange={() => togglePolicy(k)}
                    className="h-3.5 w-3.5 accent-[#7c5dfa] rounded"
                  />
                </label>
              ))}
            </div>

            <button
              type="submit"
              disabled={savingPreset}
              className="w-full rounded-lg glass-btn-primary disabled:opacity-60 text-white text-xs font-medium py-2 flex items-center justify-center gap-1.5 transition"
            >
              {savingPreset ? (
                <>
                  <LoadingSpinner className="h-3.5 w-3.5" /> Saving preset...
                </>
              ) : (
                <>
                  <Plus className="h-3.5 w-3.5" /> Save preset
                </>
              )}
            </button>
          </form>

          <div className="lg:col-span-7 rounded-2xl glass-panel overflow-hidden">
            <div className="px-4 py-3 border-b border-white/30 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900">
                Saved host presets ({presetsLoaded ? presets.length : '—'})
              </span>
              {presetsLoaded && (
                <button
                  type="button"
                  disabled={loadingPresets}
                  onClick={() => void loadPresets()}
                  className="text-[11px] font-medium text-slate-600 hover:text-slate-950 flex items-center gap-1.5 transition"
                >
                  {loadingPresets ? (
                    <LoaderOne size="sm" aria-hidden="true" />
                  ) : (
                    <RefreshCw className="h-3 w-3" />
                  )}
                  Refresh
                </button>
              )}
            </div>

            {presetsLoadError && presets.length > 0 && (
              <div className="px-4 py-2.5 border-b border-rose-500/25 bg-rose-500/12 text-xs text-rose-800 flex items-center justify-between gap-2">
                <span className="truncate">{presetsLoadError}</span>
                <button
                  type="button"
                  onClick={() => void loadPresets()}
                  className="shrink-0 text-[11px] font-semibold text-rose-700 hover:text-rose-950"
                >
                  Retry
                </button>
              </div>
            )}

            {!presetsLoaded && loadingPresets ? (
              <div
                className="py-10 flex flex-col items-center justify-center gap-3 text-xs text-slate-600"
                role="status"
                aria-live="polite"
              >
                <LoaderOne aria-hidden="true" />
                <span>Loading host presets...</span>
              </div>
            ) : presetsLoadError && presets.length === 0 ? (
              <EmptyState
                icon={AlertCircle}
                tone="error"
                title="Could not load host presets"
                description={presetsLoadError}
                action={
                  <button
                    type="button"
                    onClick={() => void loadPresets()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg glass-btn-primary text-white text-xs font-medium transition"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                }
              />
            ) : presets.length === 0 ? (
              <EmptyState
                icon={SlidersHorizontal}
                title="No saved presets yet"
                description="Save a reusable policy template on the left to launch configured meeting rooms in one click."
              />
            ) : (
              <div className="divide-y divide-white/25">
                {presets.map((pr) => {
                  const isLaunching = launchingPresetId === pr.id;
                  const isDeleting = deletingPresetId === pr.id;
                  const rowBusy = isLaunching || isDeleting || launchingPresetId !== null;
                  return (
                    <div
                      key={pr.id}
                      className="p-4 flex items-center justify-between gap-4 hover:bg-white/20 transition"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-sm font-medium text-slate-900 truncate">{pr.name}</div>
                        <div className="flex flex-wrap gap-1.5 text-[10px] text-slate-700">
                          <span className="px-1.5 py-0.5 rounded glass-subpanel uppercase">
                            {pr.initialWorkspace}
                          </span>
                          {pr.policies.waitingRoomEnabled && (
                            <span className="px-1.5 py-0.5 rounded glass-subpanel">
                              Waiting room
                            </span>
                          )}
                          {!pr.policies.allowSelfUnmute && (
                            <span className="px-1.5 py-0.5 rounded glass-subpanel">
                              Mic lockdown
                            </span>
                          )}
                          {pr.policies.lockFreeRoam && (
                            <span className="px-1.5 py-0.5 rounded glass-subpanel">
                              Follow locked
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleLaunchPreset(pr)}
                          className="px-3 py-1.5 rounded-lg glass-btn-primary disabled:opacity-55 text-white text-xs font-medium flex items-center gap-1 transition"
                        >
                          {isLaunching ? (
                            <>
                              <LoadingSpinner className="h-3 w-3" /> Launching...
                            </>
                          ) : (
                            <>
                              <Play className="h-3 w-3" /> Launch
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={isDeleting || isLaunching}
                          aria-label={`Delete preset ${pr.name}`}
                          onClick={() => void handleDeletePreset(pr.id)}
                          className="p-1.5 rounded-lg glass-btn-secondary disabled:opacity-50 text-slate-600 hover:bg-rose-500/15 hover:text-rose-700 hover:border-rose-400/40 transition"
                        >
                          {isDeleting ? (
                            <LoadingSpinner className="h-3.5 w-3.5" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* Danger Zone: Account & Data Deletion */}
        <section id="account" className="rounded-2xl border border-rose-500/35 bg-rose-500/10 backdrop-blur-md overflow-hidden">
          <div className="px-5 py-3 border-b border-rose-500/25 flex items-center justify-between gap-2">
            <h2 className="text-xs font-semibold text-rose-900">Danger zone — Account &amp; Data</h2>
            {userEmail && <span className="text-[11px] font-mono text-rose-800">{userEmail}</span>}
          </div>
          <div className="p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div className="space-y-1 max-w-xl">
              <div className="text-xs font-semibold text-slate-900">Delete your account</div>
              <p className="text-[11px] text-slate-700 leading-relaxed">
                Permanently deletes your profile, saved host presets, all meetings you host, all
                files you own, and exported archives. This action cannot be undone.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setConfirmEmail('');
                setDeleteAccountError(null);
                setDeleteModalOpen(true);
              }}
              className="shrink-0 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5 transition"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete account
            </button>
          </div>
        </section>
      </div>

      {deleteModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/30 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Delete account confirmation"
        >
          <form
            onSubmit={(e) => void handleDeleteAccount(e)}
            className="w-full max-w-md rounded-2xl glass-panel p-5 space-y-4 shadow-xl"
          >
            <div className="space-y-1">
              <h2 className="text-sm font-semibold text-rose-900">Permanently delete account?</h2>
              <p className="text-xs text-slate-700 leading-relaxed">
                Type <strong className="font-mono text-slate-900">{userEmail}</strong> to confirm
                permanent deletion of your account, hosted meetings, and files.
              </p>
            </div>
            {deleteAccountError && (
              <div className="rounded-lg border border-rose-500/35 bg-rose-500/15 px-3 py-2 text-xs text-rose-800">
                {deleteAccountError}
              </div>
            )}
            <input
              type="email"
              required
              autoFocus
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              placeholder={userEmail || 'Enter your email'}
              className="w-full rounded-lg glass-input px-3 py-2 text-xs text-slate-900"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deletingAccount}
                onClick={() => setDeleteModalOpen(false)}
                className="px-3 py-1.5 rounded-lg glass-btn-secondary text-xs font-medium text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  deletingAccount ||
                  !userEmail ||
                  confirmEmail.trim().toLowerCase() !== userEmail.trim().toLowerCase()
                }
                className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1.5 transition"
              >
                {deletingAccount ? (
                  <>
                    <LoadingSpinner className="h-3.5 w-3.5" /> Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-3.5 w-3.5" /> Delete permanently
                  </>
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
