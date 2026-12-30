import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface AuthUser {
  userId: string;
  email: string;
  name: string;
}

function getEnvOrThrow(name: string): string {
  const val = (Deno.env.get(name) ?? '').trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

function resolveSecretKey(): string {
  const dictRaw = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (dictRaw) {
    try {
      const parsed = JSON.parse(dictRaw) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // fall through
    }
  }
  const legacy = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim();
  if (legacy) return legacy;
  throw new Error('Missing SUPABASE_SECRET_KEYS or SUPABASE_SERVICE_ROLE_KEY.');
}

function resolvePublishableKey(): string {
  const dictRaw = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  if (dictRaw) {
    try {
      const parsed = JSON.parse(dictRaw) as Record<string, string>;
      if (parsed.default) return parsed.default;
    } catch {
      // fall through
    }
  }
  const legacy = (Deno.env.get('SUPABASE_ANON_KEY') ?? '').trim();
  if (legacy) return legacy;
  throw new Error('Missing SUPABASE_PUBLISHABLE_KEYS or SUPABASE_ANON_KEY.');
}

export function deriveNameFromEmail(email: string): string {
  const local = email.split('@')[0] || 'user';
  return (
    local
      .split(/[._-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
      .join(' ') || 'User'
  );
}

export function createAdminClient(): SupabaseClient {
  return createClient(getEnvOrThrow('SUPABASE_URL'), resolveSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createPublicClient(): SupabaseClient {
  return createClient(getEnvOrThrow('SUPABASE_URL'), resolvePublishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function createUserClient(accessToken: string): SupabaseClient {
  return createClient(getEnvOrThrow('SUPABASE_URL'), resolvePublishableKey(), {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function authenticateRequest(
  req: Request
): Promise<{ authUser: AuthUser; accessToken: string; userClient: SupabaseClient } | null> {
  const authHeader = req.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  const token = match?.[1]?.trim() ?? '';
  if (!token || token.startsWith('sb_')) return null;

  const publicClient = createPublicClient();
  try {
    const { data, error } = await publicClient.auth.getUser(token);
    if (error || !data.user) return null;
    const email = data.user.email ?? '';
    return {
      authUser: {
        userId: data.user.id,
        email,
        name: deriveNameFromEmail(email),
      },
      accessToken: token,
      userClient: createUserClient(token),
    };
  } catch {
    return null;
  }
}
