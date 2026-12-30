import type { SupabaseClient } from '@supabase/supabase-js';

export interface RateLimitResult {
  allowed: boolean;
  currentCount: number;
  retryAfterSec: number;
}

export async function consumeRateLimit(
  admin: SupabaseClient,
  bucketKey: string,
  windowMs: number,
  maxRequests: number,
  failClosed = false
): Promise<RateLimitResult> {
  const { data, error } = await admin.rpc('consume_rate_limit', {
    p_bucket_key: bucketKey,
    p_window_ms: windowMs,
    p_max_requests: maxRequests,
  });

  if (error || !Array.isArray(data) || data.length === 0) {
    return failClosed
      ? { allowed: false, currentCount: maxRequests, retryAfterSec: 30 }
      : { allowed: true, currentCount: 0, retryAfterSec: 1 };
  }

  const row = data[0] as { allowed: boolean; current_count: number; reset_at: string };
  const resetMs = new Date(row.reset_at).getTime();
  const retryAfterSec = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
  return {
    allowed: Boolean(row.allowed),
    currentCount: Number(row.current_count ?? 1),
    retryAfterSec,
  };
}
