import './config/env.js';
import http from 'node:http';
import express from 'express';
import { env } from './config/env.js';
import { initRedis, shutdownRedis } from './config/redis.js';
import { getProjectRefFromUrl } from './config/supabase.js';
import { configureApp } from './createApp.js';
import { flushAllRoomsOnShutdown } from './services/room.service.js';
import { attachWebSocketServer } from './ws/wsServer.js';

initRedis();

const app = express();
configureApp(app);
const server = http.createServer(app);
attachWebSocketServer(server);

if (!process.env.VERCEL) {
  server.listen(env.PORT, () => {
    console.log(
      `[VoxBoard Server] Listening on http://localhost:${env.PORT} (Supabase: ${getProjectRefFromUrl()})`
    );
  });
}

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[VoxBoard Server] Received ${signal}, flushing active rooms & shutting down...`);
  try {
    await Promise.all([flushAllRoomsOnShutdown(), shutdownRedis()]);
  } catch {
    // ignore shutdown errors
  }
  if (server.listening) {
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5_000).unref();
  } else {
    process.exit(0);
  }
}

process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));

export default server;
