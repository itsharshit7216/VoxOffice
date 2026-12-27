import type {
  ActiveRoomListing,
  AuthUser,
  HostPreset,
  MeetingHistoryEntry,
  RoomPolicies,
  RoomSnapshot,
  SystemTelemetry,
  WorkspaceFileEntry,
  WorkspaceTab,
} from '@/types';
import { getSupabaseAccessToken, supabase } from './supabase';

async function authHeaders(): Promise<Record<string, string>> {
  const token = await getSupabaseAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = await authHeaders();
  let res = await fetch(input, {
    ...init,
    headers: {
      ...headers,
      ...(init.headers as Record<string, string> | undefined),
    },
  });

  if (res.status === 401 && headers.Authorization) {
    const { data } = await supabase.auth.refreshSession();
    const fresh = data.session?.access_token;
    if (fresh) {
      res = await fetch(input, {
        ...init,
        headers: {
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${fresh}`,
        },
      });
    }
  }
  return res;
}

export async function registerUser(
  email: string,
  password: string
): Promise<{ needsEmailConfirmation: boolean; user: AuthUser | null }> {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { data, error } = await supabase.auth.signUp({
    email: email.trim().toLowerCase(),
    password,
    options: origin ? { emailRedirectTo: origin } : undefined,
  });
  if (error) throw new Error(error.message);

  if (!data.session) {
    return { needsEmailConfirmation: true, user: null };
  }

  const user = await fetchCurrentUserStrict(data.session.access_token);
  return { needsEmailConfirmation: false, user };
}

export async function resendConfirmationEmail(email: string): Promise<void> {
  const origin = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim().toLowerCase(),
    options: origin ? { emailRedirectTo: origin } : undefined,
  });
  if (error) throw new Error(error.message);
}

export async function verifySignupOtp(email: string, token: string): Promise<AuthUser> {
  const { data, error } = await supabase.auth.verifyOtp({
    email: email.trim().toLowerCase(),
    token: token.trim(),
    type: 'email',
  });
  if (error) throw new Error(error.message);

  return fetchCurrentUserStrict(data.session?.access_token);
}

export async function sendPasswordResetEmail(email: string): Promise<void> {
  const redirectTo =
    typeof window !== 'undefined' ? `${window.location.origin}/reset-password` : undefined;
  const { error } = await supabase.auth.resetPasswordForEmail(
    email.trim().toLowerCase(),
    redirectTo ? { redirectTo } : undefined
  );
  if (error) throw new Error(error.message);
}

export async function verifyRecoveryOtp(email: string, token: string): Promise<void> {
  const { error } = await supabase.auth.verifyOtp({
    email: email.trim().toLowerCase(),
    token: token.trim(),
    type: 'recovery',
  });
  if (error) throw new Error(error.message);
}

export async function verifyTokenHashLink(
  tokenHash: string,
  type: 'email' | 'recovery' | 'invite' | 'email_change' | 'signup' | 'magiclink'
): Promise<{ isRecovery: boolean; user: AuthUser | null }> {
  const { data, error } = await supabase.auth.verifyOtp({
    token_hash: tokenHash,
    type,
  });
  if (error) throw new Error(error.message);
  if (type === 'recovery') {
    return { isRecovery: true, user: null };
  }
  const user = await fetchCurrentUserStrict(data.session?.access_token);
  return { isRecovery: false, user };
}

export async function updateUserPassword(newPassword: string): Promise<AuthUser> {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw new Error(error.message);
  return fetchCurrentUserStrict();
}

export async function loginUser(email: string, password: string): Promise<AuthUser> {
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  });
  if (error) throw new Error(error.message);

  return fetchCurrentUserStrict(data.session?.access_token);
}

export async function signOutUser(): Promise<void> {
  await supabase.auth.signOut();
}

async function fetchCurrentUserStrict(directToken?: string): Promise<AuthUser> {
  const token = directToken || (await getSupabaseAccessToken());
  if (!token) {
    throw new Error('Authentication session token missing after sign in.');
  }

  const res = await fetch('/api/auth/me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    let detail = '';
    try {
      const text = await res.text();
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: string };
          detail = parsed.error || text;
        } catch {
          detail = text;
        }
      }
    } catch {
      // ignore body read error
    }
    throw new Error(
      detail
        ? `Unable to load user profile (HTTP ${res.status}): ${detail.slice(0, 180)}`
        : `Unable to load user profile (HTTP ${res.status}).`
    );
  }
  const data = (await res.json()) as { user?: AuthUser };
  if (!data.user) {
    throw new Error('Server returned an empty user profile response.');
  }
  return data.user;
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const { data: claimsData, error: claimsErr } = await supabase.auth.getClaims();
  if (claimsErr || !claimsData?.claims?.sub) {
    return null;
  }

  const res = await authFetch('/api/auth/me');
  if (!res.ok) return null;
  const data = (await res.json()) as { user: AuthUser };
  return data.user;
}

export async function updateProfilePreferences(prefs: {
  displayName?: string;
  defaultMicDeviceId?: string;
  joinMuted?: boolean;
  pushToTalk?: boolean;
}): Promise<AuthUser> {
  const res = await authFetch('/api/auth/profile', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(prefs),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to save preferences');
  return data.user;
}

export async function fetchSystemTelemetry(): Promise<SystemTelemetry> {
  const res = await authFetch('/api/system/status');
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to load system status');
  return data;
}

export interface ContactSuggestion {
  email: string;
  name: string;
  color: string;
}

export async function fetchContacts(): Promise<ContactSuggestion[]> {
  const res = await authFetch('/api/contacts');
  if (!res.ok) return [];
  const data = (await res.json()) as { contacts?: ContactSuggestion[] };
  return data.contacts ?? [];
}

export async function listActiveRooms(): Promise<ActiveRoomListing[]> {
  const res = await authFetch('/api/rooms');
  if (!res.ok) throw new Error('Failed to load rooms');
  const data = (await res.json()) as { rooms: ActiveRoomListing[] };
  return data.rooms;
}

export async function createMeetingRoom(input: {
  title: string;
  agenda?: string;
  passcode?: string;
  waitingRoomEnabled?: boolean;
  allowSelfUnmute?: boolean;
  initialWorkspace?: WorkspaceTab;
  policies?: Partial<RoomPolicies>;
}): Promise<{ token: string; participantId: string; room: RoomSnapshot }> {
  const res = await authFetch('/api/rooms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to create room');
  return data;
}

export async function joinMeetingRoom(input: {
  code: string;
  passcode?: string;
  requestedRole?: 'EDITOR' | 'VIEWER';
}): Promise<
  | { status: 'ACTIVE'; token: string; participantId: string; room: RoomSnapshot }
  | {
      status: 'WAITING';
      ticketToken: string;
      waitId: string;
      roomMeta: { code: string; title: string; agenda: string };
    }
> {
  const res = await authFetch(`/api/rooms/${encodeURIComponent(input.code.trim())}/join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to join room');
  return data;
}

export async function validateRoomSession(
  code: string,
  roomToken: string
): Promise<{ participantId: string; room: RoomSnapshot }> {
  const res = await authFetch(`/api/rooms/${encodeURIComponent(code)}/session`, {
    headers: { 'x-room-token': roomToken },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Invalid room session');
  return data;
}

export async function updateRoomPreJoin(
  code: string,
  roomToken: string,
  patch: { displayName?: string; title?: string }
): Promise<{ participantId: string; room: RoomSnapshot }> {
  const res = await authFetch(`/api/rooms/${encodeURIComponent(code)}/prejoin`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'x-room-token': roomToken,
    },
    body: JSON.stringify(patch),
  });
  const data = (await res.json()) as {
    participantId?: string;
    room?: RoomSnapshot;
    error?: string;
  };
  if (!res.ok || !data.room) {
    throw new Error(data.error || 'Failed to update meeting details');
  }
  return { participantId: data.participantId || '', room: data.room };
}

export async function fetchWorkspaceFiles(): Promise<WorkspaceFileEntry[]> {
  const res = await authFetch('/api/files');
  if (!res.ok) throw new Error('Failed to load workspace files');
  const data = (await res.json()) as { files: WorkspaceFileEntry[] };
  return data.files;
}

export async function fetchMeetingHistory(): Promise<MeetingHistoryEntry[]> {
  const res = await authFetch('/api/history');
  if (!res.ok) throw new Error('Failed to load meeting history');
  const data = (await res.json()) as { history: MeetingHistoryEntry[] };
  return data.history;
}

export async function fetchHostPresets(): Promise<HostPreset[]> {
  const res = await authFetch('/api/presets');
  if (!res.ok) throw new Error('Failed to load host presets');
  const data = (await res.json()) as { presets: HostPreset[] };
  return data.presets;
}

export async function createHostPreset(input: {
  name: string;
  initialWorkspace: WorkspaceTab;
  policies: RoomPolicies;
}): Promise<HostPreset> {
  const res = await authFetch('/api/presets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to save preset');
  return data.preset;
}

export async function deleteHostPreset(id: string): Promise<void> {
  const res = await authFetch(`/api/presets/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete preset');
}

export async function importDocxFile(
  code: string,
  roomToken: string,
  file: File
): Promise<{ blocksCount: number }> {
  const form = new FormData();
  form.append('file', file);
  const sbToken = (await getSupabaseAccessToken()) || '';
  const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/import/docx`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${roomToken}`, 'x-supabase-token': sbToken },
    body: form,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to import .docx file');
  return data;
}

export async function importPptxFile(
  code: string,
  roomToken: string,
  file: File
): Promise<{ slidesCount: number }> {
  const form = new FormData();
  form.append('file', file);
  const sbToken = (await getSupabaseAccessToken()) || '';
  const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/import/pptx`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${roomToken}`, 'x-supabase-token': sbToken },
    body: form,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Failed to import .pptx file');
  return data;
}

export function getExportDocxUrl(code: string, roomToken: string, accessToken?: string): string {
  const base = `/api/rooms/${encodeURIComponent(code)}/export/docx?token=${encodeURIComponent(roomToken)}`;
  return accessToken ? `${base}&authToken=${encodeURIComponent(accessToken)}` : base;
}

export function getExportPptxUrl(code: string, roomToken: string, accessToken?: string): string {
  const base = `/api/rooms/${encodeURIComponent(code)}/export/pptx?token=${encodeURIComponent(roomToken)}`;
  return accessToken ? `${base}&authToken=${encodeURIComponent(accessToken)}` : base;
}

export function getExportDocxWithAuthUrl(code: string, accessToken: string): string {
  return `/api/rooms/${encodeURIComponent(code)}/export/docx?authToken=${encodeURIComponent(accessToken)}`;
}

export function getExportPptxWithAuthUrl(code: string, accessToken: string): string {
  return `/api/rooms/${encodeURIComponent(code)}/export/pptx?authToken=${encodeURIComponent(accessToken)}`;
}

export async function translateSpeechText(input: {
  text: string;
  sourceLang: string;
  targetLang: string;
}): Promise<{ translatedText: string; fallback: boolean }> {
  const res = await authFetch('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as {
    translatedText?: string;
    fallback?: boolean;
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Translation unavailable');
  }
  return {
    translatedText: data.translatedText || input.text,
    fallback: Boolean(data.fallback),
  };
}
