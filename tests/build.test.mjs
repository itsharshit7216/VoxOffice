import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const clientDistDir = path.join(rootDir, 'client', 'dist');
const serverDistDir = path.join(rootDir, 'server', 'dist');

const BUNDLE_SECRET_PATTERNS = [
  { label: 'Supabase secret key', regex: /\bsb_secret_[A-Za-z0-9_-]{12,}/ },
  { label: 'Private key block', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  {
    label: 'Hardcoded fallback secret',
    regex: new RegExp(['voxboard', 'dev', 'enterprise', 'secret', '2026'].join('-')),
  },
  { label: 'Live Stripe secret key', regex: /\bsk_live_[A-Za-z0-9]{16,}/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
];

describe('production build artifacts', () => {
  it('emits client index.html with valid referenced JS and CSS assets', () => {
    const indexPath = path.join(clientDistDir, 'index.html');
    assert.equal(fs.existsSync(indexPath), true, 'client/dist/index.html is missing');

    const html = fs.readFileSync(indexPath, 'utf8');
    const assetRefs = Array.from(
      html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g),
      (match) => match[1]
    );
    assert.ok(assetRefs.length > 0, 'Expected at least one hashed asset reference in index.html');

    for (const rel of assetRefs) {
      const fullPath = path.join(clientDistDir, rel);
      assert.equal(fs.existsSync(fullPath), true, `Missing referenced asset: ${rel}`);
      assert.ok(fs.statSync(fullPath).size > 0, `Empty referenced asset: ${rel}`);
    }
  });

  it('contains no secret keys or private blocks in client bundle output', () => {
    const assetsDir = path.join(clientDistDir, 'assets');
    assert.equal(fs.existsSync(assetsDir), true, 'client/dist/assets is missing');

    const files = fs
      .readdirSync(assetsDir)
      .filter((name) => name.endsWith('.js') || name.endsWith('.css'));
    assert.ok(files.length > 0, 'Expected built JS/CSS files in client/dist/assets');

    for (const name of files) {
      const text = fs.readFileSync(path.join(assetsDir, name), 'utf8');
      for (const rule of BUNDLE_SECRET_PATTERNS) {
        assert.equal(
          rule.regex.test(text),
          false,
          `Detected ${rule.label} inside client/dist/assets/${name}`
        );
      }
    }
  });

  it('emits required compiled server entry modules', () => {
    for (const rel of ['index.js', 'createApp.js', 'services/room.service.js']) {
      const fullPath = path.join(serverDistDir, rel);
      assert.equal(fs.existsSync(fullPath), true, `Missing server/dist/${rel}`);
      assert.ok(fs.statSync(fullPath).size > 0, `Empty server/dist/${rel}`);
    }
  });
});
