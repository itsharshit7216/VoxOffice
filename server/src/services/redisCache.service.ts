import crypto from 'node:crypto';
import { getRedisCommandClient, redisKey } from '../config/redis.js';

const UNLOCK_LUA = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
else
  return 0
end
`;

export function profileCacheKey(userId: string): string {
  return `cache:profile:${userId}`;
}

export function roomCodeCacheKey(code: string): string {
  return `cache:room:code:${code.trim().toUpperCase()}`;
}

export function roomSnapshotCacheKey(roomId: string): string {
  return `cache:room:snapshot:${roomId}`;
}

export function translationCacheKey(src: string, dst: string, text: string): string {
  const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 24);
  return `cache:translate:${src}:${dst}:${hash}`;
}

export async function cacheGetJson<T>(key: string): Promise<T | null> {
  const client = getRedisCommandClient();
  if (!client) return null;
  try {
    const raw = await client.get(redisKey(key));
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function cacheSetJson(
  key: string,
  value: unknown,
  ttlSeconds: number
): Promise<void> {
  const client = getRedisCommandClient();
  if (!client) return;
  try {
    await client.set(redisKey(key), JSON.stringify(value), 'EX', Math.max(1, ttlSeconds));
  } catch {
    // Cache writes are best-effort; fallback cleanly to primary store
  }
}

export async function cacheDelete(...keys: string[]): Promise<void> {
  const client = getRedisCommandClient();
  if (!client || keys.length === 0) return;
  try {
    await client.del(...keys.map(redisKey));
  } catch {
    // ignore best-effort invalidation failure
  }
}

export async function acquireDistributedLock(
  lockName: string,
  ttlMs = 15_000
): Promise<string | null> {
  const client = getRedisCommandClient();
  if (!client) {
    // Single-instance fallback when Redis is unconfigured
    return `local-${crypto.randomUUID()}`;
  }
  const token = crypto.randomUUID();
  try {
    const res = await client.set(redisKey(`lock:${lockName}`), token, 'PX', ttlMs, 'NX');
    return res === 'OK' ? token : null;
  } catch {
    return `fallback-${token}`;
  }
}

export async function releaseDistributedLock(lockName: string, token: string): Promise<void> {
  if (!token || token.startsWith('local-') || token.startsWith('fallback-')) return;
  const client = getRedisCommandClient();
  if (!client) return;
  try {
    await client.eval(UNLOCK_LUA, 1, redisKey(`lock:${lockName}`), token);
  } catch {
    // lock will auto-expire via PX TTL
  }
}
