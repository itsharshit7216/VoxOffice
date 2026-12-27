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

const DEFAULT_EMPTY_ROOM_TIMEOUT_MS = 30 * 60 * 1000;

export const env = {
  PORT: Number(process.env.PORT || 4000),
  VOXBOARD_SECRET:
    process.env.VOXBOARD_SECRET || 'voxboard-dev-enterprise-secret-2026',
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
} as const;

if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) {
  throw new Error(
    `Missing SUPABASE_URL or SUPABASE_PUBLISHABLE_KEY (configure in root .env at ${path.resolve(
      ROOT_DIR,
      '.env'
    )} or Vercel Project Environment Variables)`
  );
}
