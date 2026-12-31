import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const require = createRequire(path.join(clientDir, 'package.json'));
const esbuild = require('esbuild');

const bundled = await esbuild.build({
  entryPoints: [path.join(clientDir, 'src/services/cameraManager.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});

const camMod = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
);

class FakeTrack {
  constructor(kind = 'video') {
    this.kind = kind;
    this.readyState = 'live';
    this.stopped = false;
    this.onended = null;
  }
  stop() {
    this.stopped = true;
    this.readyState = 'ended';
  }
}

class FakeStream {
  constructor(tracks) {
    this._tracks = tracks;
  }
  getTracks() {
    return this._tracks;
  }
  getVideoTracks() {
    return this._tracks.filter((t) => t.kind === 'video');
  }
}

class FakeRTCPeerConnection {
  static instances = [];
  constructor() {
    this.closed = false;
    this.senders = [];
    this.remoteDescription = null;
    this.onicecandidate = null;
    this.ontrack = null;
    FakeRTCPeerConnection.instances.push(this);
  }
  addTrack(track) {
    const sender = {
      track,
      params: { encodings: [{}] },
      applied: [],
      getParameters() {
        return structuredClone(this.params);
      },
      async setParameters(next) {
        this.params = structuredClone(next);
        this.applied.push(structuredClone(next));
      },
    };
    this.senders.push(sender);
    return sender;
  }
  getSenders() {
    return this.senders;
  }
  async createOffer() {
    return { type: 'offer', sdp: 'fake-offer' };
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'fake-answer' };
  }
  async setLocalDescription() {}
  async setRemoteDescription(desc) {
    this.remoteDescription = desc;
  }
  async addIceCandidate() {}
  async getStats() {
    return new Map();
  }
  close() {
    this.closed = true;
  }
}

describe('CameraManager adaptive quality and audio-only mode', () => {
  it('selects expected quality tiers from network metrics', () => {
    assert.equal(camMod.selectQualityTier({ effectiveType: '4g', rttMs: 40, downlinkMbps: 10 }).tier, 'high');
    assert.equal(camMod.selectQualityTier({ effectiveType: '3g', rttMs: 90 }).tier, 'medium');
    assert.equal(camMod.selectQualityTier({ rttMs: 260 }).tier, 'medium');
    assert.equal(camMod.selectQualityTier({ packetLossRatio: 0.04 }).tier, 'medium');
    assert.equal(camMod.selectQualityTier({ downlinkMbps: 1.2 }).tier, 'medium');
    assert.equal(camMod.selectQualityTier({ effectiveType: '2g' }).tier, 'low');
    assert.equal(camMod.selectQualityTier({ saveData: true }).tier, 'low');
    assert.equal(camMod.selectQualityTier({ rttMs: 520 }).tier, 'low');
    assert.equal(camMod.selectQualityTier({ packetLossRatio: 0.1 }).tier, 'low');
    assert.equal(camMod.selectQualityTier({ downlinkMbps: 0.4 }).tier, 'low');
  });

  it('downgrades immediately on slow network, upgrades after 3 healthy samples, and enforces audio-only mode', async () => {
    FakeRTCPeerConnection.instances = [];
    const origNav = globalThis.navigator;
    const origPc = globalThis.RTCPeerConnection;
    const origSdp = globalThis.RTCSessionDescription;
    const signals = [];
    const cameraStates = [];
    const qualityEvents = [];
    const remoteEvents = [];
    const track = new FakeTrack('video');

    globalThis.RTCPeerConnection = FakeRTCPeerConnection;
    globalThis.RTCSessionDescription = class {
      constructor(init) {
        Object.assign(this, init);
      }
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        mediaDevices: {
          getUserMedia: async () => new FakeStream([track]),
        },
      },
    });

    try {
      const fakeClient = {
        sendCameraState: (on) => cameraStates.push(on),
        sendWebRtcSignal: (to, sig) => signals.push({ to, sig }),
      };
      const manager = new camMod.CameraManager(fakeClient, 'self-1', {
        onRemoteStream: (uid, st) => remoteEvents.push({ uid, st }),
        onQualityChange: (tier, reason) => qualityEvents.push({ tier, reason }),
      });

      await manager.startCamera(['peer-1']);
      const sendPc = FakeRTCPeerConnection.instances[0];
      assert.equal(sendPc.senders[0].params.encodings[0].maxBitrate, 450_000);

      // Slow network triggers immediate downgrade to 'low' (180p / 10fps / 90kbps)
      assert.equal(manager.applyNetworkMetrics({ rttMs: 600 }), 'low');
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(sendPc.senders[0].params.encodings[0].maxBitrate, 90_000);
      assert.equal(sendPc.senders[0].params.encodings[0].maxFramerate, 10);
      assert.equal(sendPc.senders[0].params.encodings[0].scaleResolutionDownBy, 2);

      // Single healthy sample does not flap back up; 3 consecutive samples step up to 'medium'
      assert.equal(manager.applyNetworkMetrics({ rttMs: 30, downlinkMbps: 12 }), 'low');
      assert.equal(manager.applyNetworkMetrics({ rttMs: 30, downlinkMbps: 12 }), 'low');
      assert.equal(manager.applyNetworkMetrics({ rttMs: 30, downlinkMbps: 12 }), 'medium');

      // Receive a remote offer before enabling audio-only
      await manager.handleSignal('peer-2', {
        channel: 'camera',
        role: 'tx',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'remote-offer' },
      });
      const recvPc = FakeRTCPeerConnection.instances[1];
      assert.ok(recvPc && !recvPc.closed);

      // Enabling audio-only stops camera upload AND closes incoming video peer
      manager.setAudioOnly(true);
      assert.equal(manager.isActive(), false);
      assert.equal(track.stopped, true);
      assert.equal(recvPc.closed, true);
      assert.equal(cameraStates[cameraStates.length - 1], false);
      assert.ok(remoteEvents.some((e) => e.uid === 'peer-2' && e.st === null));

      // Cannot start camera or accept incoming offers while in audio-only mode
      assert.equal(await manager.startCamera(['peer-1']), false);
      const countBefore = FakeRTCPeerConnection.instances.length;
      await manager.handleSignal('peer-3', {
        channel: 'camera',
        role: 'tx',
        type: 'offer',
        sdp: { type: 'offer', sdp: 'ignored-offer' },
      });
      assert.equal(FakeRTCPeerConnection.instances.length, countBefore);

      // Exiting audio-only requests fresh offers from active video peers
      manager.setAudioOnly(false, ['peer-2']);
      assert.ok(
        signals.some(
          (s) =>
            s.to === 'peer-2' &&
            s.sig.channel === 'camera' &&
            s.sig.type === 'request-offer'
        )
      );

      manager.destroy();
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
      globalThis.RTCPeerConnection = origPc;
      globalThis.RTCSessionDescription = origSdp;
    }
  });
});
