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

export function configureApp(app: express.Express): express.Express {
  app.set('trust proxy', 1);
  app.use(cors());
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

  // Handle Multer upload errors & oversized JSON bodies cleanly as JSON responses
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
      res.status(400).json({ error: err.message || 'Invalid file upload.' });
      return;
    }
    const bodyErr = err as { type?: string; status?: number; message?: string };
    if (bodyErr.type === 'entity.too.large' || bodyErr.status === 413) {
      res.status(413).json({ error: 'Request payload exceeds maximum allowed size.' });
      return;
    }
    if (bodyErr.message) {
      res.status(bodyErr.status || 400).json({ error: bodyErr.message });
      return;
    }
    next(err);
  });

  return app;
}

export function createApp(): express.Express {
  return configureApp(express());
}
