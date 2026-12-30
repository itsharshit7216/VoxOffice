import { timingSafeEqualStr } from './security.ts';

function getSecretOrThrow(): string {
  const secret = (Deno.env.get('VOXBOARD_SECRET') ?? '').trim();
  if (!secret || secret.length < 24) {
    throw new Error('VOXBOARD_SECRET_NOT_CONFIGURED');
  }
  return secret;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let str = '';
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function hmacSign(data: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return base64UrlEncode(new Uint8Array(sig));
}

export async function signHs256Jwt(
  payload: Record<string, unknown>,
  expiresInSeconds = 86_400
): Promise<string> {
  const secret = getSecretOrThrow();
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const bodyB64 = base64UrlEncode(
    new TextEncoder().encode(
      JSON.stringify({
        ...payload,
        iat: nowSec,
        exp: nowSec + expiresInSeconds,
      })
    )
  );
  const sig = await hmacSign(`${headerB64}.${bodyB64}`, secret);
  return `${headerB64}.${bodyB64}.${sig}`;
}

export async function verifyHs256Jwt<T extends Record<string, unknown>>(
  token: string
): Promise<T | null> {
  if (!token) return null;
  let secret: string;
  try {
    secret = getSecretOrThrow();
  } catch {
    return null;
  }
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, bodyB64, sigB64] = parts;
  const expectedSig = await hmacSign(`${headerB64}.${bodyB64}`, secret);
  if (!timingSafeEqualStr(sigB64, expectedSig)) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64))) as {
      alg?: string;
    };
    if (header.alg !== 'HS256') return null;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(bodyB64))) as T & {
      exp?: number;
    };
    if (typeof payload.exp === 'number' && payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}
