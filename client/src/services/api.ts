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

async function invokeEdgeFunction<T>(
  functionName: 'voxboard-profile' | 'voxboard-workspace' | 'voxboard-rooms',
  body: Record<string, unknown>,
  directToken?: string
): Promise<T> {
  const token = directToken || (await getSupabaseAccessToken());
  if (!token) {
    throw new Error('Authentication session token missing.');
  }

  const call = (accessToken: string) =>
    supabase.functions.invoke<T>(functionName, {
      body,
      headers: { Authorization: `Bearer ${accessToken}` },
    });

  let { data, error } = await call(token);
  if (error && !directToken) {
    const status = (error as { context?: Response }).context?.status;
    if (status === 401) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      const fresh = refreshed.session?.access_token;
      if (fresh) {
        ({ data, error } = await call(fresh));
      }
    }
  }

  if (error) {
    const ctx = (error as { context?: Response }).context;
    if (ctx && typeof ctx.json === 'function') {
      try {
        const parsed = (await ctx.json()) as { error?: string };
        if (parsed?.error) throw new Error(parsed.error);
      } catch (inner) {
        if (inner instanceof Error && inner.message && inner.message !== error.message) {
          throw inner;
        }
      }
    }
    throw new Error(error.message || `Edge Function ${functionName} failed.`);
  }

  return data as T;
}

async function fetchCurrentUserStrict(directToken?: string): Promise<AuthUser> {
  const data = await invokeEdgeFunction<{ user?: AuthUser }>(
    'voxboard-profile',
    { action: 'get' },
    directToken
  );
  if (!data?.user) {
    throw new Error('Server returned an empty user profile response.');
  }
  return data.user;
}

export async function fetchCurrentUser(): Promise<AuthUser | null> {
  const { data: claimsData, error: claimsErr } = await supabase.auth.getClaims();
  if (claimsErr || !claimsData?.claims?.sub) {
    return null;
  }

  try {
    const data = await invokeEdgeFunction<{ user: AuthUser }>('voxboard-profile', {
      action: 'get',
    });
    return data.user ?? null;
  } catch {
    return null;
  }
}

export async function updateProfilePreferences(prefs: {
  displayName?: string;
  defaultMicDeviceId?: string;
  joinMuted?: boolean;
  pushToTalk?: boolean;
}): Promise<AuthUser> {
  const data = await invokeEdgeFunction<{ user: AuthUser }>('voxboard-profile', {
    action: 'update',
    ...prefs,
  });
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
  try {
    const data = await invokeEdgeFunction<{ contacts?: ContactSuggestion[] }>(
      'voxboard-workspace',
      { action: 'contacts' }
    );
    return data.contacts ?? [];
  } catch {
    return [];
  }
}

export async function listActiveRooms(): Promise<ActiveRoomListing[]> {
  const data = await invokeEdgeFunction<{ rooms: ActiveRoomListing[] }>('voxboard-rooms', {
    action: 'list',
  });
  return data.rooms ?? [];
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
  return invokeEdgeFunction<{ token: string; participantId: string; room: RoomSnapshot }>(
    'voxboard-rooms',
    { action: 'create', ...input }
  );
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
  return invokeEdgeFunction('voxboard-rooms', {
    action: 'join',
    code: input.code.trim(),
    passcode: input.passcode,
    requestedRole: input.requestedRole,
  });
}

export interface GuestRoomInfo {
  code: string;
  title: string;
  agenda: string;
  status: 'ACTIVE' | 'ENDED';
  hasPasscode: boolean;
  waitingRoomEnabled: boolean;
  isLocked: boolean;
  isFull: boolean;
}

export async function fetchGuestRoomInfo(code: string): Promise<GuestRoomInfo> {
  const res = await fetch(`/api/rooms/${encodeURIComponent(code.trim())}/guest-info`);
  const data = (await res.json()) as GuestRoomInfo & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || 'Meeting room not found.');
  }
  return data;
}

export async function joinMeetingAsGuest(input: {
  code: string;
  displayName: string;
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
  const res = await fetch(`/api/rooms/${encodeURIComponent(input.code.trim())}/guest-join`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      displayName: input.displayName.trim(),
      passcode: input.passcode,
      requestedRole: input.requestedRole,
    }),
  });
  const data = (await res.json()) as {
    status?: 'ACTIVE' | 'WAITING';
    token?: string;
    participantId?: string;
    room?: RoomSnapshot;
    ticketToken?: string;
    waitId?: string;
    roomMeta?: { code: string; title: string; agenda: string };
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Unable to join meeting as guest.');
  }
  if (data.status === 'WAITING' && data.ticketToken && data.roomMeta) {
    return {
      status: 'WAITING',
      ticketToken: data.ticketToken,
      waitId: data.waitId || '',
      roomMeta: data.roomMeta,
    };
  }
  if (data.status === 'ACTIVE' && data.token && data.room) {
    return {
      status: 'ACTIVE',
      token: data.token,
      participantId: data.participantId || '',
      room: data.room,
    };
  }
  throw new Error('Unexpected response when joining as guest.');
}

export async function validateRoomSession(
  code: string,
  roomToken: string,
  isGuest = false
): Promise<{ participantId: string; room: RoomSnapshot }> {
  if (isGuest) {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code.trim())}/session`, {
      headers: { 'x-room-token': roomToken },
    });
    const data = (await res.json()) as {
      participantId?: string;
      room?: RoomSnapshot;
      error?: string;
    };
    if (!res.ok || !data.room) {
      throw new Error(data.error || 'Guest session expired.');
    }
    return { participantId: data.participantId || '', room: data.room };
  }
  return invokeEdgeFunction('voxboard-rooms', {
    action: 'session',
    code,
    roomToken,
  });
}

export async function mintWsTicket(roomToken: string, isGuest = false): Promise<string> {
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-room-token': roomToken,
    },
    body: JSON.stringify({ roomToken }),
  };
  const res = isGuest
    ? await fetch('/api/rooms/ws-ticket', init)
    : await authFetch('/api/rooms/ws-ticket', init);
  const data = (await res.json()) as { ticket?: string; error?: string };
  if (!res.ok || !data.ticket) {
    throw new Error(data.error || 'Failed to obtain WebSocket ticket');
  }
  return data.ticket;
}

export async function updateRoomPreJoin(
  code: string,
  roomToken: string,
  patch: { displayName?: string; title?: string },
  isGuest = false
): Promise<{ participantId: string; room: RoomSnapshot }> {
  const init: RequestInit = {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'x-room-token': roomToken,
    },
    body: JSON.stringify(patch),
  };
  const res = isGuest
    ? await fetch(`/api/rooms/${encodeURIComponent(code)}/prejoin`, init)
    : await authFetch(`/api/rooms/${encodeURIComponent(code)}/prejoin`, init);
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
  const data = await invokeEdgeFunction<{ files: WorkspaceFileEntry[] }>('voxboard-workspace', {
    action: 'files',
  });
  return data.files ?? [];
}

export async function fetchMeetingHistory(): Promise<MeetingHistoryEntry[]> {
  const data = await invokeEdgeFunction<{ history: MeetingHistoryEntry[] }>(
    'voxboard-workspace',
    { action: 'history' }
  );
  return data.history ?? [];
}

export async function fetchHostPresets(): Promise<HostPreset[]> {
  const data = await invokeEdgeFunction<{ presets: HostPreset[] }>('voxboard-workspace', {
    action: 'presets_list',
  });
  return data.presets ?? [];
}

export async function createHostPreset(input: {
  name: string;
  initialWorkspace: WorkspaceTab;
  policies: RoomPolicies;
}): Promise<HostPreset> {
  const data = await invokeEdgeFunction<{ preset: HostPreset }>('voxboard-workspace', {
    action: 'presets_create',
    ...input,
  });
  return data.preset;
}

export async function deleteHostPreset(id: string): Promise<void> {
  await invokeEdgeFunction<{ ok: boolean }>('voxboard-workspace', {
    action: 'presets_delete',
    id,
  });
}

export async function deleteWorkspaceFile(fileId: string): Promise<void> {
  await invokeEdgeFunction<{ ok: boolean }>('voxboard-workspace', {
    action: 'file_delete',
    fileId,
  });
}

export async function deleteMeetingRoom(code: string): Promise<void> {
  await invokeEdgeFunction<{ ok: boolean }>('voxboard-rooms', {
    action: 'delete',
    code: code.trim().toUpperCase(),
  });
}

export async function deleteUserAccount(confirmEmail: string): Promise<void> {
  await invokeEdgeFunction<{ ok: boolean }>('voxboard-profile', {
    action: 'delete_account',
    confirmEmail: confirmEmail.trim().toLowerCase(),
  });
}

export async function importDocxFile(
  code: string,
  roomToken: string,
  file: File
): Promise<{
  blocksCount: number;
  docUpdateBase64?: string;
  fileId?: string;
  fileTitle?: string;
}> {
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
): Promise<{
  slidesCount: number;
  slidesUpdateBase64?: string;
  fileId?: string;
  fileTitle?: string;
}> {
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

export async function downloadRoomExport(
  code: string,
  format: 'docx' | 'pptx',
  roomToken?: string,
  isGuest = false
): Promise<void> {
  const headers: Record<string, string> = {};
  if (roomToken) headers['x-room-token'] = roomToken;

  const res = isGuest
    ? await fetch(`/api/rooms/${encodeURIComponent(code)}/export/${format}`, { headers })
    : await authFetch(`/api/rooms/${encodeURIComponent(code)}/export/${format}`, { headers });

  if (res.ok) {
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const match = /filename="([^"]+)"/i.exec(disposition);
    const filename = match?.[1] || `${code}.${format}`;
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    return;
  }

  if (isGuest) {
    throw new Error(`Unable to export .${format} file as guest.`);
  }

  // Fallback to short-lived signed Supabase Storage URL via Edge Function for archived meetings
  const signed = await invokeEdgeFunction<{ url: string | null; available: boolean }>(
    'voxboard-rooms',
    { action: 'export_url', code, format }
  );
  if (signed?.url) {
    const a = document.createElement('a');
    a.href = signed.url;
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }

  throw new Error(`Unable to export .${format} file.`);
}

export async function translateSpeechText(input: {
  text: string;
  sourceLang: string;
  targetLang: string;
}): Promise<{ translatedText: string; fallback: boolean }> {
  const data = await invokeEdgeFunction<{
    translatedText?: string;
    fallback?: boolean;
  }>('voxboard-workspace', { action: 'translate', ...input });
  return {
    translatedText: data?.translatedText || input.text,
    fallback: Boolean(data?.fallback),
  };
}
