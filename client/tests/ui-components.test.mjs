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

async function loadUiTestHarness() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voxboard-ui-test-'));
  const outfile = path.join(tmpDir, 'harness.cjs');

  await esbuild.build({
    stdin: {
      contents: `
        import React from 'react';
        import { renderToStaticMarkup } from 'react-dom/server';
        import { Clock } from 'lucide-react';
        import { EmptyState, LoadingCard, LoadingSpinner } from '@/components/ui/empty-state';
        import { LoaderOne } from '@/components/ui/loader';
        import { Skeleton } from '@/components/ui/skeleton';

        export const renderLoaderOne = (props) => renderToStaticMarkup(<LoaderOne {...props} />);
        export const renderSpinner = (cls) => renderToStaticMarkup(<LoadingSpinner className={cls} />);
        export const renderLoadingCard = (props) => renderToStaticMarkup(<LoadingCard {...props} />);
        export const renderEmptyState = (props) =>
          renderToStaticMarkup(
            <EmptyState
              icon={Clock}
              {...props}
              action={props.actionLabel ? <button type="button">{props.actionLabel}</button> : undefined}
            />
          );
        export const renderSkeleton = (cls) => renderToStaticMarkup(<Skeleton className={cls} />);
      `,
      resolveDir: clientDir,
      loader: 'tsx',
      sourcefile: 'ui-harness.tsx',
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

describe('shared loading and empty-state UI components', () => {
  let harness;
  let cleanup;

  before(async () => {
    const loaded = await loadUiTestHarness();
    harness = loaded.harness;
    cleanup = loaded.cleanup;
  });

  after(() => {
    cleanup?.();
  });

  it('renders accessible LoaderOne, LoadingSpinner, LoadingCard, and Skeleton markup', () => {
    const loaderHtml = harness.renderLoaderOne({});
    assert.match(loaderHtml, /role="status"/);
    assert.match(loaderHtml, /aria-label="Loading"/);
    assert.equal((loaderHtml.match(/loader-one-dot/g) || []).length, 3);

    const spinnerHtml = harness.renderSpinner('h-5 w-5');
    assert.match(spinnerHtml, /loader-one-dot-sm/);
    assert.match(spinnerHtml, /bg-current/);
    assert.match(spinnerHtml, /aria-hidden="true"/);

    const cardHtml = harness.renderLoadingCard({
      label: 'Loading VoxBoard...',
      description: 'Checking your session',
    });
    assert.match(cardHtml, /role="status"/);
    assert.match(cardHtml, /aria-live="polite"/);
    assert.equal((cardHtml.match(/loader-one-dot/g) || []).length, 3);
    assert.match(cardHtml, /Loading VoxBoard\.\.\./);
    assert.match(cardHtml, /Checking your session/);

    const skeletonHtml = harness.renderSkeleton('h-4 w-24');
    assert.match(skeletonHtml, /animate-pulse/);
  });

  it('renders default and error EmptyState variants with optional actions', () => {
    const emptyHtml = harness.renderEmptyState({
      title: 'No meeting history yet',
      description: 'Start a meeting to record decisions.',
      actionLabel: 'Start a meeting',
    });
    assert.match(emptyHtml, /No meeting history yet/);
    assert.match(emptyHtml, /Start a meeting/);
    assert.match(emptyHtml, /<button/);

    const errorHtml = harness.renderEmptyState({
      tone: 'error',
      compact: true,
      title: 'Could not load presets',
      description: 'Network offline',
    });
    assert.match(errorHtml, /Could not load presets/);
    assert.match(errorHtml, /text-rose-800/);
  });
});
