import type http from 'node:http';
import { WebSocketServer } from 'ws';
import { env } from '../config/env.js';
import { consumeDistributedRateLimit, extractClientIp } from '../middleware/rateLimit.js';
import {
  handleActiveSocketConnection,
  handleWaitingSocketConnection,
  verifySessionToken,
} from '../services/room.service.js';

export function attachWebSocketServer(server: http.Server): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: env.MAX_WS_PAYLOAD_BYTES,
  });

  server.on('upgrade', (req, socket, head) => {
    void (async () => {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const ip = extractClientIp(req);
      const rateCheck = await consumeDistributedRateLimit(
        `ws-upgrade:${ip}`,
        env.RATE_LIMIT_WINDOW_MS,
        env.WS_UPGRADE_RATE_MAX
      );
      if (socket.destroyed) return;
      if (!rateCheck.allowed) {
        socket.write(
          `HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${rateCheck.retryAfterSec}\r\n\r\n`
        );
        socket.destroy();
        return;
      }

      const token = url.searchParams.get('token') || '';
      const authToken = url.searchParams.get('authToken') || '';
      const payload = verifySessionToken(token);
      if (!payload) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        if (payload.waiting) {
          void handleWaitingSocketConnection(ws, payload, authToken);
        } else {
          void handleActiveSocketConnection(ws, payload, authToken);
        }
      });
    })();
  });

  return wss;
}
