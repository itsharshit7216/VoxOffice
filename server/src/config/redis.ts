import crypto from 'node:crypto';
import { Redis, type RedisOptions } from 'ioredis';
import { env } from './env.js';

export const SERVER_INSTANCE_ID = crypto.randomUUID();

export interface RedisHealthStatus {
  configured: boolean;
  connected: boolean;
  latencyMs: number | null;
  mode: 'redis' | 'memory-fallback' | 'reconnecting';
  tls: boolean;
}

export type RemoteRoomEventHandler = (
  roomId: string,
  payload: Record<string, unknown>
) => void;

const isLocalHostOnly = env.REDIS_HOST === 'localhost' || env.REDIS_HOST === '127.0.0.1';
const hasSplitCreds = Boolean(env.REDIS_HOST && (isLocalHostOnly || env.REDIS_PASSWORD));
const isConfigured = Boolean(env.REDIS_URL || hasSplitCreds);
const isUrlLocal =
  env.REDIS_URL.includes('@localhost') ||
  env.REDIS_URL.includes('@127.0.0.1') ||
  env.REDIS_URL.startsWith('redis://localhost') ||
  env.REDIS_URL.startsWith('redis://127.0.0.1');
const usesTls = env.REDIS_URL
  ? env.REDIS_URL.startsWith('rediss://') ||
    (!isUrlLocal && (env.REDIS_TLS || env.REDIS_URL.includes('.upstash.io')))
  : env.REDIS_TLS;

let commandClient: Redis | null = null;
let subscriberClient: Redis | null = null;
let ready = false;
let shuttingDown = false;
let lastErrorLoggedAt = 0;
let roomEventHandler: RemoteRoomEventHandler | null = null;

export function redisKey(key: string): string {
  return `${env.REDIS_KEY_PREFIX}${key}`;
}

function logRedisErrorOnce(label: string, err: unknown): void {
  const now = Date.now();
  if (now - lastErrorLoggedAt < 15_000) return;
  lastErrorLoggedAt = now;
  const msg = err instanceof Error ? err.message : String(err);
  console.warn(`[VoxBoard Redis] ${label}: ${msg}`);
}

function buildRedisOptions(): RedisOptions {
  return {
    family: 0,
    keepAlive: 30_000,
    connectTimeout: 8_000,
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    retryStrategy(times) {
      if (shuttingDown) return null;
      return Math.min(200 * times + Math.floor(Math.random() * 100), 5_000);
    },
    ...(usesTls ? { tls: {} } : {}),
  };
}

function createClientInstance(): Redis {
  const opts = buildRedisOptions();
  if (env.REDIS_URL) {
    const normalizedUrl =
      usesTls && env.REDIS_URL.startsWith('redis://')
        ? `rediss://${env.REDIS_URL.slice('redis://'.length)}`
        : env.REDIS_URL;
    return new Redis(normalizedUrl, opts);
  }
  return new Redis({
    ...opts,
    host: env.REDIS_HOST,
    port: env.REDIS_PORT,
    username: env.REDIS_USERNAME || undefined,
    password: env.REDIS_PASSWORD || undefined,
  });
}

function getRoomChannelPrefix(): string {
  return redisKey('room:');
}

export function initRedis(): void {
  if (!isConfigured) {
    if (env.REDIS_HOST && !env.REDIS_PASSWORD) {
      console.log(
        `[VoxBoard Redis] REDIS_HOST (${env.REDIS_HOST}) is set without REDIS_PASSWORD — paste your token into REDIS_PASSWORD in voxboard/.env (running in memory-fallback until then).`
      );
    } else {
      console.log(
        '[VoxBoard Redis] Not configured (set REDIS_URL or REDIS_HOST in voxboard/.env) — running in memory-fallback mode.'
      );
    }
    return;
  }
  if (commandClient) return;

  commandClient = createClientInstance();
  subscriberClient = createClientInstance();

  commandClient.on('ready', () => {
    ready = true;
    console.log(
      `[VoxBoard Redis] Connected cleanly (${usesTls ? 'TLS' : 'TCP'}, prefix="${env.REDIS_KEY_PREFIX}")`
    );
  });

  commandClient.on('close', () => {
    ready = false;
  });

  commandClient.on('end', () => {
    ready = false;
  });

  commandClient.on('error', (err) => {
    ready = false;
    logRedisErrorOnce('Command connection error', err);
  });

  subscriberClient.on('error', (err) => {
    logRedisErrorOnce('Subscriber connection error', err);
  });

  const channelPrefix = getRoomChannelPrefix();
  const pattern = `${channelPrefix}*`;

  subscriberClient.on('ready', () => {
    void subscriberClient?.psubscribe(pattern).catch((err) => {
      logRedisErrorOnce('Pub/Sub psubscribe error', err);
    });
  });

  subscriberClient.on('pmessage', (_pattern, channel, message) => {
    if (!channel.startsWith(channelPrefix)) return;
    const roomId = channel.slice(channelPrefix.length);
    if (!roomId || !roomEventHandler) return;
    try {
      const parsed = JSON.parse(message) as Record<string, unknown>;
      if (parsed.originInstanceId === SERVER_INSTANCE_ID) return;
      roomEventHandler(roomId, parsed);
    } catch {
      // ignore malformed pubsub frame
    }
  });
}

export function setRoomEventHandler(handler: RemoteRoomEventHandler): void {
  roomEventHandler = handler;
}

export function isRedisConfigured(): boolean {
  return isConfigured;
}

export function isRedisReady(): boolean {
  return Boolean(commandClient && ready && commandClient.status === 'ready');
}

export function getRedisCommandClient(): Redis | null {
  return isRedisReady() ? commandClient : null;
}

export async function publishRoomEvent(
  roomId: string,
  payload: Record<string, unknown>
): Promise<boolean> {
  const client = getRedisCommandClient();
  if (!client) return false;
  try {
    const channel = `${getRoomChannelPrefix()}${roomId}`;
    await client.publish(
      channel,
      JSON.stringify({
        originInstanceId: SERVER_INSTANCE_ID,
        ...payload,
      })
    );
    return true;
  } catch {
    return false;
  }
}

export async function checkRedisHealth(): Promise<RedisHealthStatus> {
  if (!isConfigured) {
    return {
      configured: false,
      connected: false,
      latencyMs: null,
      mode: 'memory-fallback',
      tls: false,
    };
  }

  if (!commandClient || commandClient.status !== 'ready') {
    return {
      configured: true,
      connected: false,
      latencyMs: null,
      mode: 'reconnecting',
      tls: usesTls,
    };
  }

  const startedAt = Date.now();
  try {
    const pong = await Promise.race([
      commandClient.ping(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('PING timeout')), 2_500)
      ),
    ]);
    const connected = String(pong).toUpperCase() === 'PONG';
    return {
      configured: true,
      connected,
      latencyMs: connected ? Date.now() - startedAt : null,
      mode: connected ? 'redis' : 'reconnecting',
      tls: usesTls,
    };
  } catch {
    return {
      configured: true,
      connected: false,
      latencyMs: null,
      mode: 'reconnecting',
      tls: usesTls,
    };
  }
}

export async function shutdownRedis(): Promise<void> {
  shuttingDown = true;
  ready = false;
  const tasks: Promise<unknown>[] = [];
  if (subscriberClient) {
    const sub = subscriberClient;
    subscriberClient = null;
    tasks.push(sub.quit().catch(() => sub.disconnect()));
  }
  if (commandClient) {
    const cmd = commandClient;
    commandClient = null;
    tasks.push(cmd.quit().catch(() => cmd.disconnect()));
  }
  await Promise.all(tasks);
}
