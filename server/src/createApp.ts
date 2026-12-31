import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { CLIENT_DIST_DIR, env } from './config/env.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { authRouter } from './routes/auth.routes.js';
import { healthRouter } from './routes/health.routes.js';
import { roomsRouter } from './routes/rooms.routes.js';
import { workspaceRouter } from './routes/workspace.routes.js';

const PROJECT_VERCEL_PREVIEW_RE =
  /^https:\/\/voxoffice-[a-z0-9-]+-itsharshit7216-9798s-projects\.vercel\.app$/i;

export function isOriginAllowed(origin: string | undefined | null, hostHeader?: string): boolean {
  if (!origin) return true; // Same-origin or non-browser client
  const clean = origin.trim().replace(/\/+$/, '');
  if (env.ALLOWED_ORIGINS.includes(clean)) return true;
  if (PROJECT_VERCEL_PREVIEW_RE.test(clean)) return true;
  // Always permit exact same-host origin when deployed behind a proxy/custom domain
  if (hostHeader) {
    try {
      const originHost = new URL(clean).host.toLowerCase();
      if (originHost === hostHeader.trim().toLowerCase()) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export function configureApp(app: express.Express): express.Express {
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY_HOPS);

  // Strict HTTP security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(), payment=()');
    next();
  });

  // Strict CORS allowlist (never wildcard '*')
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !isOriginAllowed(origin, req.headers.host)) {
      res.status(403).json({ error: 'Origin not allowed.' });
      return;
    }
    cors({
      origin: (reqOrigin, cb) => {
        if (!reqOrigin || isOriginAllowed(reqOrigin, req.headers.host)) {
          cb(null, true);
        } else {
          cb(null, false);
        }
      },
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type', 'X-Room-Token', 'X-Supabase-Token'],
      maxAge: 86_400,
    })(req, res, next);
  });

  app.use(express.json({ limit: env.MAX_JSON_BODY_LIMIT }));

  const apiRateLimiter = createRateLimiter({
    name: 'api-general',
    windowMs: env.RATE_LIMIT_WINDOW_MS,
    max: env.RATE_LIMIT_API_MAX,
    skip: (req) => req.path === '/health',
  });
  app.use('/api', apiRateLimiter);

  app.use('/api', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/rooms', roomsRouter);
  app.use('/api', workspaceRouter);

  if (fs.existsSync(CLIENT_DIST_DIR)) {
    app.use(express.static(CLIENT_DIST_DIR));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
      res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
    });
  }

  // Handle Multer upload errors & oversized JSON bodies cleanly without leaking internals
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        const maxMb = Math.max(1, Math.round(env.MAX_IMPORT_FILE_BYTES / (1024 * 1024)));
        res.status(413).json({
          error: `File exceeds the maximum allowed upload size of ${maxMb} MB.`,
        });
        return;
      }
      res.status(400).json({ error: 'Invalid file upload.' });
      return;
    }
    const bodyErr = err as { type?: string; status?: number; message?: string };
    if (bodyErr.type === 'entity.too.large' || bodyErr.status === 413) {
      res.status(413).json({ error: 'Request payload exceeds maximum allowed size.' });
      return;
    }
    if (bodyErr.status && bodyErr.status >= 400 && bodyErr.status < 500) {
      res.status(bodyErr.status).json({ error: bodyErr.message || 'Invalid request.' });
      return;
    }
    if (env.NODE_ENV !== 'production') {
      console.error('[VoxBoard Server] Unhandled error:', err);
    }
    res.status(500).json({ error: 'Internal server error.' });
    void next;
  });

  return app;
}

export function createApp(): express.Express {
  return configureApp(express());
}
