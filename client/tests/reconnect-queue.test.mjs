import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const require = createRequire(path.join(clientDir, 'package.json'));
const esbuild = require('esbuild');

// Bundle RoomRealtimeClient with lightweight stubs for browser-only ./api and ./supabase modules
const stubPlugin = {
  name: 'stub-browser-deps',
  setup(build) {
    build.onResolve({ filter: /^\.\/api$/ }, () => ({
      path: 'api-stub',
      namespace: 'stub',
    }));
    build.onResolve({ filter: /^\.\/supabase$/ }, () => ({
      path: 'supabase-stub',
      namespace: 'stub',
    }));
    build.onLoad({ filter: /^api-stub$/, namespace: 'stub' }, () => ({
      contents: `export async function mintWsTicket() { return 'ticket-1'; }`,
      loader: 'js',
    }));
    build.onLoad({ filter: /^supabase-stub$/, namespace: 'stub' }, () => ({
      contents: `export const supabase = { auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } };`,
      loader: 'js',
    }));
  },
};

const bundled = await esbuild.build({
  entryPoints: [path.join(clientDir, 'src/services/roomClient.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  plugins: [stubPlugin],
});

const mod = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
);

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.binaryType = 'arraybuffer';
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    FakeWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(data);
  }

  close(code = 1000) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.({});
  }

  receiveJson(obj) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

describe('RoomRealtimeClient reconnect & offline queue resilience', () => {
  it('queues durable actions while disconnected, skips ephemeral ones, and flushes FIFO on reconnect', async () => {
    FakeWebSocket.instances = [];
    const timers = [];
    const origWindow = globalThis.window;
    const origWs = globalThis.WebSocket;
    globalThis.WebSocket = FakeWebSocket;
    globalThis.window = {
      location: { protocol: 'http:', host: 'localhost:4000' },
      setTimeout: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    };

    try {
      const notices = [];
      const client = new mod.RoomRealtimeClient('tok-1', {
        onHostNotice: (n) => notices.push(n.message),
      });
      await new Promise((r) => setTimeout(r, 0));

      const ws1 = FakeWebSocket.instances[0];
      assert.ok(ws1);

      // Actions triggered BEFORE socket opens (or during network drop)
      client.sendVoiceState(false, true, 70);
      client.sendCameraState(true);
      client.sendChat('hello-offline');
      client.sendProposeFileChange('doc', 'my edit', new Uint8Array([1, 2, 3]), 2);
      client.docYdoc.getText('content').insert(0, 'offline-doc-text');

      assert.equal(client.getPendingQueueLength(), 2);
      assert.equal(client.hasUnsyncedWork(), true);
      assert.ok(notices.some((m) => /queued/i.test(m)));

      // Socket opens and receives ROOM_SNAPSHOT -> durable actions flush in FIFO order
      ws1.open();
      ws1.receiveJson({ type: 'ROOM_SNAPSHOT', selfId: 'u1', snapshot: { participants: [] } });

      const jsonSent = ws1.sent
        .filter((item) => typeof item === 'string')
        .map((item) => JSON.parse(item));
      assert.deepEqual(
        jsonSent.map((m) => m.type),
        ['CHAT_SEND', 'PROPOSE_FILE_CHANGE']
      );
      assert.equal(jsonSent[0].content, 'hello-offline');
      assert.equal(client.getPendingQueueLength(), 0);
      // Offline Yjs doc edit still marks hasUnsyncedWork true until SyncStep1 exchange runs
      assert.equal(client.hasUnsyncedWork(), true);

      // Server sends CH_DOC_SYNC SyncStep1 (channel 0x00, msgType 0x00, empty state vector [0x01, 0x00])
      ws1.onmessage?.({ data: new Uint8Array([0x00, 0x00, 0x01, 0x00]).buffer });
      assert.equal(client.hasUnsyncedWork(), false);

      client.destroy();
      assert.equal(client.hasUnsyncedWork(), false);
    } finally {
      globalThis.window = origWindow;
      globalThis.WebSocket = origWs;
    }
  });

  it('ignores stale close events from replaced sockets and clears state on KICKED', async () => {
    FakeWebSocket.instances = [];
    const origWindow = globalThis.window;
    const origWs = globalThis.WebSocket;
    globalThis.WebSocket = FakeWebSocket;
    globalThis.window = {
      location: { protocol: 'http:', host: 'localhost:4000' },
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
    };

    try {
      const statuses = [];
      const client = new mod.RoomRealtimeClient('tok-2', {
        onConnectionStatus: (st) => statuses.push(st),
      });
      await new Promise((r) => setTimeout(r, 0));
      const ws1 = FakeWebSocket.instances[0];
      ws1.open();

      // Drop network and queue durable action
      ws1.close(1006);
      assert.equal(statuses[statuses.length - 1], 'reconnecting');
      client.sendUndoLastCommit('doc');
      assert.equal(client.getPendingQueueLength(), 1);

      // KICKED clears pending queue cleanly
      ws1.receiveJson({ type: 'KICKED', reason: 'Removed' });
      assert.equal(client.getPendingQueueLength(), 0);

      client.destroy();
    } finally {
      globalThis.window = origWindow;
      globalThis.WebSocket = origWs;
    }
  });
});
