import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Root of the VoxBoard repository (`voxboard/`), regardless of build output (`dist/` vs `src/`). */
export const ROOT_DIR = path.resolve(__dirname, '../../../');
export const CLIENT_DIST_DIR = path.resolve(ROOT_DIR, 'client/dist');

const envCandidates = [
  path.resolve(ROOT_DIR, '.env'),
  path.resolve(process.cwd(), '.env'),
];

const resolvedEnvPath = envCandidates.find((candidate) => fs.existsSync(candidate));
if (resolvedEnvPath) {
  dotenv.config({ path: resolvedEnvPath });
} else {
  dotenv.config();
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function parseAllowedOrigins(): string[] {
  const defaults = [
    'https://voxoffice-sable.vercel.app',
    'http://localhost:5173',
    'http://localhost:4000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:4000',
  ];
  const raw = (process.env.ALLOWED_ORIGINS || '').trim();
  const extra = raw
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (process.env.PUBLIC_APP_URL) {
    extra.push(process.env.PUBLIC_APP_URL.trim().replace(/\/+$/, ''));
  }
  if (process.env.VERCEL_URL) {
    extra.push(`https://${process.env.VERCEL_URL.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '')}`);
  }
  if (process.env.RENDER_EXTERNAL_URL) {
    extra.push(process.env.RENDER_EXTERNAL_URL.trim().replace(/\/+$/, ''));
  }

  return Array.from(new Set([...defaults, ...extra]));
}

const DEFAULT_EMPTY_ROOM_TIMEOUT_MS = 30 * 60 * 1000;
const voxboardSecret = (process.env.VOXBOARD_SECRET || '').trim();

if (!voxboardSecret || voxboardSecret.length < 24) {
  throw new Error(
    `Missing or weak VOXBOARD_SECRET (must be at least 24 characters). Configure it in ${path.resolve(
      ROOT_DIR,
      '.env'
    )} or your deployment environment variables.`
  );
}

export const env = {
  PORT: Number(process.env.PORT || 4000),
  NODE_ENV: (process.env.NODE_ENV || 'development').trim(),
  VOXBOARD_SECRET: voxboardSecret,
  ALLOWED_ORIGINS: parseAllowedOrigins(),
  TRUST_PROXY_HOPS: parseNonNegativeInt(process.env.TRUST_PROXY_HOPS, 1),
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY || '',
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY || '',
  REDIS_URL: (process.env.REDIS_URL || '').trim(),
  REDIS_HOST: (process.env.REDIS_HOST || '').trim(),
  REDIS_PORT: parsePositiveInt(process.env.REDIS_PORT, 6379),
  REDIS_USERNAME: (process.env.REDIS_USERNAME || 'default').trim(),
  REDIS_PASSWORD: (process.env.REDIS_PASSWORD || '').trim(),
  REDIS_TLS: process.env.REDIS_TLS === 'true',
  REDIS_KEY_PREFIX: (process.env.REDIS_KEY_PREFIX || 'voxboard:').trim() || 'voxboard:',
  EMPTY_ROOM_TIMEOUT_MS: parsePositiveInt(
    process.env.EMPTY_ROOM_TIMEOUT_MS,
    DEFAULT_EMPTY_ROOM_TIMEOUT_MS
  ),
  MAX_IMPORT_FILE_BYTES: parsePositiveInt(
    process.env.MAX_IMPORT_FILE_BYTES,
    10 * 1024 * 1024
  ),
  MAX_JSON_BODY_LIMIT: process.env.MAX_JSON_BODY_LIMIT || '1mb',
  MAX_WS_PAYLOAD_BYTES: parsePositiveInt(
    process.env.MAX_WS_PAYLOAD_BYTES,
    512 * 1024
  ),
  MAX_YJS_DOC_BYTES: parsePositiveInt(
    process.env.MAX_YJS_DOC_BYTES,
    4 * 1024 * 1024
  ),
  RATE_LIMIT_WINDOW_MS: parsePositiveInt(
    process.env.RATE_LIMIT_WINDOW_MS,
    60 * 1000
  ),
  RATE_LIMIT_API_MAX: parsePositiveInt(process.env.RATE_LIMIT_API_MAX, 120),
  RATE_LIMIT_ROOM_JOIN_MAX: parsePositiveInt(
    process.env.RATE_LIMIT_ROOM_JOIN_MAX,
    30
  ),
  RATE_LIMIT_HEAVY_MAX: parsePositiveInt(process.env.RATE_LIMIT_HEAVY_MAX, 15),
  WS_UPGRADE_RATE_MAX: parsePositiveInt(process.env.WS_UPGRADE_RATE_MAX, 25),
  WS_MSG_BURST_MAX: parsePositiveInt(process.env.WS_MSG_BURST_MAX, 60),
  // Benchmarked P2P full-mesh ceiling: at 12 users (33 RTCPeerConnections/user),
  // video uses ~4.95 Mbps/dir at 360p (2.20 Mbps at 240p, 0.99 Mbps at 180p, 0.35 Mbps audio-only).
  MAX_ROOM_PARTICIPANTS: parsePositiveInt(process.env.MAX_ROOM_PARTICIPANTS, 12),
} as const;

if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
  throw new Error(
    `Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY (configure in root .env at ${path.resolve(
      ROOT_DIR,
      '.env'
    )} or Vercel Project Environment Variables)`
  );
}
