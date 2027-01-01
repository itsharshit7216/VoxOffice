import type { NextFunction, Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { createUserSupabaseClient, supabasePublic } from '../config/supabase.js';
import type { Database } from '../types/database.types.js';
import type { AuthTokenPayload } from '../types/index.js';

export const JWT_SECRET = env.VOXBOARD_SECRET;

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

export async function verifySupabaseJwt(token: string): Promise<AuthTokenPayload | null> {
  if (!token || token.startsWith('sb_')) return null;
  try {
    const { data, error } = await supabasePublic.auth.getClaims(token);
    if (!error && data?.claims?.sub) {
      const email = String(data.claims.email ?? '');
      return {
        userId: String(data.claims.sub),
        email,
        name: deriveNameFromEmail(email),
      };
    }

    const { data: userData, error: userErr } = await supabasePublic.auth.getUser(token);
    if (userErr || !userData.user) return null;
    const email = userData.user.email ?? '';
    return {
      userId: userData.user.id,
      email,
      name: deriveNameFromEmail(email),
    };
  } catch {
    return null;
  }
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthTokenPayload;
  supabaseAccessToken?: string;
  supabase?: SupabaseClient<Database>;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim() || '';

  if (!token) {
    res.status(401).json({ error: 'Authentication required via Authorization header.' });
    return;
  }

  const payload = await verifySupabaseJwt(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired Supabase session token.' });
    return;
  }

  req.authUser = payload;
  req.supabaseAccessToken = token;
  req.supabase = createUserSupabaseClient(token);
  next();
}

export function signRoomSessionToken(
  payload: Record<string, unknown>,
  expiresIn: '24h' | '12h' | '1h' = '24h'
): string {
  return jwt.sign(payload, JWT_SECRET, { algorithm: 'HS256', expiresIn });
}

export function verifyRoomSessionToken<T>(token: string): T | null {
  try {
    return jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as T;
  } catch {
    return null;
  }
}
