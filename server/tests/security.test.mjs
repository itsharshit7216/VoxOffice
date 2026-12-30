import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

// Safe dummy test env vars (set before loading server modules that validate env at import time)
process.env.NODE_ENV = 'test';
process.env.VOXBOARD_SECRET =
  process.env.VOXBOARD_SECRET && process.env.VOXBOARD_SECRET.length >= 24
    ? process.env.VOXBOARD_SECRET
    : 'ci-test-voxboard-secret-key-minimum-32-chars';
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'https://example-test.supabase.co';
process.env.SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_ci_test_placeholder';
// Disable Redis connections during deterministic unit tests
process.env.REDIS_URL = '';
process.env.REDIS_HOST = '';
process.env.REDIS_PASSWORD = '';

const require = createRequire(new URL('../package.json', import.meta.url));
const express = require('express');
const JSZip = require('jszip');
const Y = await import('yjs');

const { configureApp, isOriginAllowed } = await import('../dist/createApp.js');
const { attachWebSocketServer } = await import('../dist/ws/wsServer.js');
const { mintWsTicket, consumeWsTicket } = await import('../dist/services/wsTicket.service.js');
const { extractClientIp, consumeRateLimitSlot } = await import('../dist/middleware/rateLimit.js');
const {
  assertValidZipBuffer,
  exportDocxBuffer,
  exportPptxBuffer,
  importPptxToYDoc,
} = await import('../dist/services/office.service.js');
const { seedBlankWorkspace } = await import('../dist/services/templates.service.js');
const {
  buildRoomSnapshot,
  effectiveCanEditDoc,
  effectiveCanEditSlides,
  effectiveCanSpeak,
  effectiveCanUseTools,
  isHostOrCoHost,
  signSessionToken,
  verifySessionToken,
} = await import('../dist/services/room.service.js');

function startTestServer() {
  const app = configureApp(express());
  const server = http.createServer(app);
  attachWebSocketServer(server);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function rawUpgrade(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
        ...headers,
      },
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

describe('CORS & origin allowlist', () => {
  it('allows production domain, git-branch preview, deploy hash, and localhost', () => {
    assert.equal(isOriginAllowed('https://voxoffice-sable.vercel.app'), true);
    assert.equal(
      isOriginAllowed('https://voxoffice-git-main-itsharshit7216-9798s-projects.vercel.app'),
      true
    );
    assert.equal(
      isOriginAllowed('https://voxoffice-rg73y9kua-itsharshit7216-9798s-projects.vercel.app'),
      true
    );
    assert.equal(isOriginAllowed('http://localhost:5173'), true);
    assert.equal(isOriginAllowed(undefined), true);
  });

  it('blocks unrelated and attacker origins', () => {
    assert.equal(isOriginAllowed('https://evil.example'), false);
    assert.equal(isOriginAllowed('https://evil-attacker.vercel.app'), false);
    assert.equal(isOriginAllowed('https://voxoffice-evil.vercel.app'), false);
    assert.equal(isOriginAllowed('http://voxoffice-sable.vercel.app'), false);
  });
});

describe('HTTP security headers, auth & WebSocket upgrade guards', () => {
  it('enforces security headers, CORS rejection, header-only auth, and single-use WS tickets', async () => {
    const { server, port } = await startTestServer();
    try {
      const health = await fetch(`http://127.0.0.1:${port}/api/health`);
      assert.equal(health.status, 200);
      assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(health.headers.get('x-frame-options'), 'DENY');
      assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(health.headers.get('x-powered-by'), null);

      const badOrigin = await fetch(`http://127.0.0.1:${port}/api/health`, {
        headers: { Origin: 'https://evil-attacker.vercel.app' },
      });
      assert.equal(badOrigin.status, 403);

      const queryAuth = await fetch(
        `http://127.0.0.1:${port}/api/auth/me?authToken=fake.jwt.token`
      );
      assert.equal(queryAuth.status, 401);

      const queryExport = await fetch(
        `http://127.0.0.1:${port}/api/rooms/ABCD-2345/export/docx?token=fake&authToken=fake`
      );
      assert.equal(queryExport.status, 401);

      const wsEvil = await rawUpgrade(port, '/ws?ticket=abc', {
        Origin: 'https://evil-attacker.vercel.app',
      });
      assert.equal(wsEvil, 403);

      const wsLegacy = await rawUpgrade(port, '/ws?token=jwt&authToken=sb', {
        Origin: 'https://voxoffice-sable.vercel.app',
      });
      assert.equal(wsLegacy, 401);

      const wsInvalidTicket = await rawUpgrade(port, '/ws?ticket=invalid-short', {
        Origin: 'https://voxoffice-sable.vercel.app',
      });
      assert.equal(wsInvalidTicket, 401);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('WebSocket ticket & rate limiter guards', () => {
  it('consumes a minted WS ticket exactly once', async () => {
    const minted = await mintWsTicket({
      roomToken: 'rt-1',
      authToken: 'at-1',
      authUserId: 'uid-1',
    });
    assert.ok(minted.ticket.length >= 32);
    const first = await consumeWsTicket(minted.ticket);
    const second = await consumeWsTicket(minted.ticket);
    assert.equal(first?.authUserId, 'uid-1');
    assert.equal(second, null);
  });

  it('ignores spoofed leftmost X-Forwarded-For IP values', () => {
    const ip = extractClientIp({
      headers: { 'x-forwarded-for': '1.2.3.4, 203.0.113.42' },
      socket: { remoteAddress: '10.0.0.1' },
    });
    assert.equal(ip, '203.0.113.42');
  });

  it('enforces max requests per window in rate limit slot', () => {
    const key = `unit-test-${crypto.randomUUID()}`;
    assert.equal(consumeRateLimitSlot(key, 5000, 2).allowed, true);
    assert.equal(consumeRateLimitSlot(key, 5000, 2).allowed, true);
    assert.equal(consumeRateLimitSlot(key, 5000, 2).allowed, false);
  });
});

describe('Room JWT, permissions & snapshot redaction', () => {
  it('signs and verifies HS256 session tokens and rejects tampering', () => {
    const tok = signSessionToken({
      roomId: 'rm-1',
      roomCode: 'ABCD-2345',
      userId: 'usr-1',
      authUserId: 'auth-1',
      email: 'host@example.com',
      name: 'Host',
    });
    const decoded = verifySessionToken(tok);
    assert.equal(decoded?.userId, 'usr-1');
    assert.equal(verifySessionToken(`${tok.slice(0, -2)}xx`), null);
  });

  it('redacts other participants emails, waitingRoom, and auditLogs for non-controllers', () => {
    const host = {
      id: 'usr-host',
      authUserId: 'a-host',
      roomId: 'rm-1',
      email: 'host@example.com',
      name: 'Host',
      color: '#2563eb',
      role: 'HOST',
      canSpeak: true,
      forceMuted: false,
      isMuted: true,
      isSpeaking: false,
      audioLevel: 0,
      handRaised: false,
      handRaisedAt: null,
      canEditDoc: true,
      canEditSlide: true,
      online: true,
      joinedAt: 1,
    };
    const viewer = {
      ...host,
      id: 'usr-viewer',
      authUserId: 'a-viewer',
      email: 'viewer@example.com',
      name: 'Viewer',
      role: 'VIEWER',
      canSpeak: false,
      canEditDoc: false,
      canEditSlide: false,
    };
    const room = {
      id: 'rm-1',
      code: 'ABCD-2345',
      title: 'Test Room',
      agenda: '',
      hasPasscode: false,
      hostId: host.id,
      hostAuthUserId: host.authUserId,
      status: 'ACTIVE',
      createdAt: 1,
      endedAt: null,
      policies: {
        waitingRoomEnabled: true,
        isLocked: false,
        allowSelfUnmute: false,
        docLocked: false,
        slidesLocked: false,
        lockFreeRoam: false,
        priorityAudioDucking: true,
        allowParticipantTools: true,
      },
      presenter: {
        presenterId: host.id,
        activeWorkspace: 'slides',
        activeSlideIndex: 0,
        syncVersion: 1,
      },
      participants: new Map([
        [host.id, host],
        [viewer.id, viewer],
      ]),
      waitingRoom: new Map([
        ['w-1', { id: 'w-1', authUserId: 'a-w1', email: 'guest@example.com', name: 'Guest', requestedAt: 1 }],
      ]),
      chat: [],
      auditLogs: [{ id: 'aud-1', roomId: 'rm-1', actorName: 'Host', action: 'ROOM_CREATED', details: '', createdAt: 1 }],
    };

    const hostSnap = buildRoomSnapshot(room, host);
    assert.equal(hostSnap.waitingRoom.length, 1);
    assert.equal(hostSnap.auditLogs.length, 1);
    assert.equal(hostSnap.participants.find((p) => p.id === viewer.id)?.email, 'viewer@example.com');

    const viewerSnap = buildRoomSnapshot(room, viewer);
    assert.equal(viewerSnap.waitingRoom.length, 0);
    assert.equal(viewerSnap.auditLogs.length, 0);
    assert.equal(viewerSnap.participants.find((p) => p.id === host.id)?.email, '');
    assert.equal(viewerSnap.participants.find((p) => p.id === viewer.id)?.email, 'viewer@example.com');

    assert.equal(isHostOrCoHost('HOST'), true);
    assert.equal(isHostOrCoHost('VIEWER'), false);
    assert.equal(effectiveCanUseTools(room, viewer), true);
    assert.equal(effectiveCanEditDoc(room, viewer), false);
    assert.equal(effectiveCanEditSlides(room, host), true);
    assert.equal(effectiveCanSpeak(room, viewer), false);
    assert.equal(effectiveCanSpeak(room, host), true);
  });
});

describe('Office import/export safety', () => {
  it('rejects non-ZIP buffers and traversal paths', async () => {
    assert.throws(() => assertValidZipBuffer(Buffer.from('not a real zip')));
    assert.doesNotThrow(() => assertValidZipBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0])));

    const evilZip = new JSZip();
    evilZip.file('../evil.txt', 'boom');
    const evilBuf = await evilZip.generateAsync({ type: 'nodebuffer' });
    const ydoc = new Y.Doc();
    await assert.rejects(() => importPptxToYDoc(evilBuf, ydoc));
  });

  it('exports valid .docx and .pptx ZIP buffers from blank workspace', async () => {
    const docYdoc = new Y.Doc();
    const slidesYdoc = new Y.Doc();
    seedBlankWorkspace(docYdoc, slidesYdoc, 'CI Smoke Deck');

    const docxBuf = await exportDocxBuffer('CI Smoke Deck', docYdoc);
    const pptxBuf = await exportPptxBuffer('CI Smoke Deck', slidesYdoc);
    assert.doesNotThrow(() => assertValidZipBuffer(docxBuf));
    assert.doesNotThrow(() => assertValidZipBuffer(pptxBuf));
    assert.ok(docxBuf.byteLength > 500);
    assert.ok(pptxBuf.byteLength > 500);
  });
});
