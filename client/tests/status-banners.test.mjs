import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const require = createRequire(path.join(clientDir, 'package.json'));
const esbuild = require('esbuild');

async function loadHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxboard-banner-test-'));
  const outfile = path.join(tmpDir, 'harness.cjs');

  await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { describeCameraError } from '@/services/cameraManager';
        import {
          getMediaBannerCopy,
          getNetworkBannerState,
          MediaErrorBanner,
          NetworkStatusBanner,
        } from '@/components/meeting/StatusBanners';

        export { describeCameraError, getMediaBannerCopy, getNetworkBannerState };
        export const renderMediaBanner = (props) =>
          renderToStaticMarkup(<MediaErrorBanner {...props} onRetry={() => {}} />);
        export const renderNetworkBanner = (props) =>
          renderToStaticMarkup(
            <NetworkStatusBanner
              {...props}
              onRetry={() => {}}
              onEnableAudioOnly={() => {}}
              onDismiss={() => {}}
            />
          );
      `,
      resolveDir: clientDir,
      loader: 'tsx',
      sourcefile: 'status-banner-harness.tsx',
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    alias: { '@': path.join(clientDir, 'src') },
    outfile,
  });

  const harness = require(outfile);
  return {
    harness,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

describe('blocked mic/camera, weak network, and reconnecting status banners', () => {
  let harness;
  let cleanup;

  before(async () => {
    const loaded = await loadHarness();
    harness = loaded.harness;
    cleanup = loaded.cleanup;
  });

  after(() => {
    cleanup?.();
  });

  it('maps camera errors into clear actionable blocked vs hardware messages', () => {
    const origWindow = globalThis.window;
    const origNavigator = globalThis.navigator;
    try {
      Object.defineProperty(globalThis, 'window', {
        value: { isSecureContext: true, location: { origin: 'https://vox.example', host: 'vox.example' } },
        configurable: true,
      });
      Object.defineProperty(globalThis, 'navigator', {
        value: { mediaDevices: { getUserMedia: async () => null } },
        configurable: true,
      });

      const denied = harness.describeCameraError(
        Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })
      );
      assert.equal(denied.isPermissionDenied, true);
      assert.match(denied.message, /Camera permission was denied/i);
      assert.match(denied.message, /Privacy/i);

      const busy = harness.describeCameraError(
        Object.assign(new Error('Device in use'), { name: 'NotReadableError' })
      );
      assert.equal(busy.isPermissionDenied, false);
      assert.match(busy.message, /busy or blocked by another app/i);

      const missing = harness.describeCameraError(
        Object.assign(new Error('No device'), { name: 'NotFoundError' })
      );
      assert.equal(missing.isPermissionDenied, false);
      assert.match(missing.message, /No camera was found/i);

      const unsupported = harness.describeCameraError(
        Object.assign(new Error('Unsupported'), { name: 'NotSupportedError' })
      );
      assert.match(unsupported.message, /standalone Chrome or Edge/i);

      globalThis.window.isSecureContext = false;
      const insecure = harness.describeCameraError(new Error('Blocked'));
      assert.equal(insecure.isPermissionDenied, true);
      assert.match(insecure.message, /HTTPS or http:\/\/localhost/i);
    } finally {
      Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true });
      Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true });
    }
  });

  it('computes prioritized network banner states for offline, reconnecting, disconnected, and weak network', () => {
    const offline = harness.getNetworkBannerState({
      isOnline: false,
      connStatus: 'reconnecting',
      videoQuality: 'low',
      weakReason: 'Slow network (2g)',
    });
    assert.equal(offline?.kind, 'offline');
    assert.equal(offline?.tone, 'error');
    assert.equal(offline?.showRetry, true);

    const reconnecting = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'reconnecting',
      videoQuality: 'high',
    });
    assert.equal(reconnecting?.kind, 'reconnecting');
    assert.match(reconnecting?.title, /Reconnecting/i);
    assert.equal(reconnecting?.showRetry, true);

    const disconnected = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'closed',
      videoQuality: 'high',
    });
    assert.equal(disconnected?.kind, 'disconnected');
    assert.equal(disconnected?.tone, 'error');

    const weakWithCam = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'connected',
      videoQuality: 'low',
      weakReason: 'High packet loss',
      hasLocalCamera: true,
      audioOnly: false,
    });
    assert.equal(weakWithCam?.kind, 'weak');
    assert.match(weakWithCam?.description, /180p/);
    assert.equal(weakWithCam?.showAudioOnlyCta, true);

    const weakAudioOnly = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'connected',
      videoQuality: 'medium',
      weakReason: '3G connection',
      audioOnly: true,
    });
    assert.equal(weakAudioOnly?.showAudioOnlyCta, false);
    assert.match(weakAudioOnly?.description, /Audio-only mode is on/i);

    const healthy = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'connected',
      videoQuality: 'high',
      weakReason: null,
    });
    assert.equal(healthy, null);
  });

  it('renders accessible MediaErrorBanner and NetworkStatusBanner markup', () => {
    const micHtml = harness.renderMediaBanner({
      kind: 'mic',
      message: 'Permission denied by browser.',
      isPermissionDenied: true,
    });
    assert.match(micHtml, /role="alert"/);
    assert.match(micHtml, /Microphone is blocked/);
    assert.match(micHtml, /Retry microphone/);
    assert.match(micHtml, /browser address bar/i);

    const camHtml = harness.renderMediaBanner({
      kind: 'camera',
      message: 'Camera blocked.',
      isPermissionDenied: true,
    });
    assert.match(camHtml, /Camera is blocked/);
    assert.match(camHtml, /Retry camera/);

    const reconnectState = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'reconnecting',
      videoQuality: 'high',
    });
    const reconnectHtml = harness.renderNetworkBanner({ state: reconnectState });
    assert.match(reconnectHtml, /role="status"/);
    assert.match(reconnectHtml, /Reconnecting to the meeting/);
    assert.match(reconnectHtml, /Retry now/);
    assert.match(reconnectHtml, /loader-one-dot-sm/);

    const weakState = harness.getNetworkBannerState({
      isOnline: true,
      connStatus: 'connected',
      videoQuality: 'medium',
      weakReason: 'Elevated latency',
      hasLocalCamera: false,
      audioOnly: false,
    });
    const weakHtml = harness.renderNetworkBanner({ state: weakState });
    assert.match(weakHtml, /Weak network detected/);
    assert.match(weakHtml, /Switch to audio-only/);
  });
});
