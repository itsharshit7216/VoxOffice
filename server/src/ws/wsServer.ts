import type http from 'node:http';
import { type WebSocket, WebSocketServer } from 'ws';
import { env } from '../config/env.js';
import { isOriginAllowed } from '../createApp.js';
import { consumeDistributedRateLimit, extractClientIp } from '../middleware/rateLimit.js';
import {
  handleActiveSocketConnection,
  handleWaitingSocketConnection,
  verifySessionToken,
} from '../services/room.service.js';
import { consumeWsTicket } from '../services/wsTicket.service.js';

interface LivenessWebSocket extends WebSocket {
  isAlive?: boolean;
}

const HEARTBEAT_INTERVAL_MS = 15_000;

export function attachWebSocketServer(server: http.Server): WebSocketServer {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: env.MAX_WS_PAYLOAD_BYTES,
  });

  // Terminate dead connections (lost Wi-Fi / closed laptop) so departed users vanish in real time.
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const ws = client as LivenessWebSocket;
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try {
        ws.ping();
      } catch {
        ws.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  server.on('upgrade', (req, socket, head) => {
    void (async () => {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      // Cross-Site WebSocket Hijacking (CSWSH) protection
      const origin = req.headers.origin;
      if (origin && !isOriginAllowed(origin, req.headers.host)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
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

      // Require single-use opaque short-lived ticket (no long-lived JWTs in WS URLs)
      const ticket = url.searchParams.get('ticket') || '';
      const record = await consumeWsTicket(ticket);
      if (socket.destroyed) return;
      if (!record) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const payload = verifySessionToken(record.roomToken);
      if (!payload || payload.authUserId !== record.authUserId) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        const livenessWs = ws as LivenessWebSocket;
        livenessWs.isAlive = true;
        livenessWs.on('pong', () => {
          livenessWs.isAlive = true;
        });
        if (payload.waiting) {
          void handleWaitingSocketConnection(ws, payload, record.authToken);
        } else {
          void handleActiveSocketConnection(ws, payload, record.authToken);
        }
      });
    })();
  });

  return wss;
}
