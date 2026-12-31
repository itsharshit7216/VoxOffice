import { createClient } from '@supabase/supabase-js';
import type { Database } from '@/types/database';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string;

if (!supabaseUrl || !supabasePublishableKey) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY in root .env');
}

const TAB_ID_STORAGE_KEY = 'voxboard_auth_tab_id';

function getPerTabAuthStorageKey(): string {
  if (typeof window === 'undefined') return 'voxboard-auth-ssr';
  try {
    let tabId = window.sessionStorage.getItem(TAB_ID_STORAGE_KEY);
    if (!tabId) {
      tabId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(TAB_ID_STORAGE_KEY, tabId);
    }
    return `voxboard-auth-${tabId}`;
  } catch {
    return 'voxboard-auth-fallback';
  }
}

export const supabase = createClient<Database>(supabaseUrl, supabasePublishableKey, {
  auth: {
    // Isolate sessions per tab (storage + BroadcastChannel key) so logging into one tab
    // never overwrites or mirrors into another tab's signed-in account.
    storage: typeof window !== 'undefined' ? window.sessionStorage : undefined,
    storageKey: getPerTabAuthStorageKey(),
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

supabase.auth.onAuthStateChange((_event, session) => {
  void supabase.realtime.setAuth(session?.access_token ?? '');
});

export async function getSupabaseAccessToken(): Promise<string | null> {
  const { data } = await supabase.auth.getSession();
  const session = data.session;
  if (!session) return null;

  const expiresAtMs = (session.expires_at ?? 0) * 1000;
  if (expiresAtMs && expiresAtMs < Date.now() + 30_000) {
    const { data: refreshed } = await supabase.auth.refreshSession();
    return refreshed.session?.access_token ?? session.access_token;
  }

  return session.access_token;
}

export function subscribeToSupabaseTables(
  channelName: string,
  tables: string[],
  onChange: () => void
): () => void {
  let cancelled = false;
  let timer: number | null = null;
  let channel: ReturnType<typeof supabase.channel> | null = null;

  const trigger = () => {
    if (cancelled) return;
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      if (!cancelled) onChange();
    }, 180);
  };

  void getSupabaseAccessToken()
    .then((token) => {
      if (cancelled || !token) return;
      void supabase.realtime.setAuth(token);
      let ch = supabase.channel(`${channelName}-${Math.random().toString(36).slice(2, 8)}`);
      for (const table of tables) {
        ch = ch.on(
          'postgres_changes',
          { event: '*', schema: 'public', table },
          trigger
        );
      }
      channel = ch.subscribe();
    })
    .catch(() => {
      // ignore offline or unauthenticated subscription errors
    });

  return () => {
    cancelled = true;
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (channel) {
      void supabase.removeChannel(channel);
      channel = null;
    }
  };
}
