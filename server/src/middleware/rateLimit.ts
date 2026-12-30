import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';
import { getRedisCommandClient, redisKey } from '../config/redis.js';

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

// Periodically prune expired local fallback buckets to keep memory footprint bounded.
const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets.entries()) {
    if (entry.resetAt <= now) {
      buckets.delete(key);
    }
  }
}, 60_000);
pruneTimer.unref?.();

const REDIS_RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

export interface RateCheckResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
}

/**
 * Extracts client IP safely without trusting spoofable client-supplied leftmost X-Forwarded-For values.
 * For Express requests, relies on `req.ip` (bounded by `trust proxy` hop count).
 * For raw Node `IncomingMessage` (WebSocket upgrades), takes the right-most proxy-appended entry only when `TRUST_PROXY_HOPS > 0`.
 */
export function extractClientIp(req: {
  ip?: string;
  headers?: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}): string {
  if (req.ip) {
    return req.ip.replace(/^::ffff:/, '');
  }
  if (env.TRUST_PROXY_HOPS > 0) {
    const forwarded = req.headers?.['x-forwarded-for'];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    if (raw) {
      const parts = raw
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const idx = Math.max(0, parts.length - env.TRUST_PROXY_HOPS);
      const candidate = parts[idx];
      if (candidate) return candidate.replace(/^::ffff:/, '');
    }
  }
  return (req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

export function consumeRateLimitSlot(
  bucketKey: string,
  windowMs: number,
  maxRequests: number
): RateCheckResult {
  const now = Date.now();
  const existing = buckets.get(bucketKey);

  if (!existing || existing.resetAt <= now) {
    const resetAt = now + windowMs;
    buckets.set(bucketKey, { count: 1, resetAt });
    return {
      allowed: true,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - 1),
      resetAt,
      retryAfterSec: Math.ceil(windowMs / 1000),
    };
  }

  if (existing.count >= maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return {
      allowed: false,
      limit: maxRequests,
      remaining: 0,
      resetAt: existing.resetAt,
      retryAfterSec,
    };
  }

  existing.count += 1;
  return {
    allowed: true,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetAt: existing.resetAt,
    retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
  };
}

export async function consumeDistributedRateLimit(
  bucketKey: string,
  windowMs: number,
  maxRequests: number
): Promise<RateCheckResult> {
  const redis = getRedisCommandClient();
  if (!redis) {
    return consumeRateLimitSlot(bucketKey, windowMs, maxRequests);
  }

  try {
    const raw = (await redis.eval(
      REDIS_RATE_LIMIT_LUA,
      1,
      redisKey(`rl:${bucketKey}`),
      String(windowMs)
    )) as [number, number];

    const current = Number(raw?.[0] ?? 1);
    const pttl = Math.max(1, Number(raw?.[1] ?? windowMs));
    const resetAt = Date.now() + pttl;
    const retryAfterSec = Math.max(1, Math.ceil(pttl / 1000));

    return {
      allowed: current <= maxRequests,
      limit: maxRequests,
      remaining: Math.max(0, maxRequests - current),
      resetAt,
      retryAfterSec,
    };
  } catch {
    return consumeRateLimitSlot(bucketKey, windowMs, maxRequests);
  }
}

export function createRateLimiter(options: {
  name: string;
  windowMs: number;
  max: number;
  skip?: (req: Request) => boolean;
}) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (options.skip?.(req)) {
      next();
      return;
    }

    const ip = extractClientIp(req);
    const key = `${options.name}:${ip}`;
    const result = await consumeDistributedRateLimit(key, options.windowMs, options.max);

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAt / 1000)));

    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: 'Rate limit exceeded. Please slow down and try again shortly.',
        retryAfterSec: result.retryAfterSec,
      });
      return;
    }

    next();
  };
}
