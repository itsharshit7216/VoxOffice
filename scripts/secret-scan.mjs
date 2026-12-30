import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_FILE_PATTERNS = [
  /(^|\/)\.env$/i,
  /(^|\/)\.env\.(?!example$)/i,
  /\.pem$/i,
  /\.key$/i,
  /id_rsa/i,
];

const FORBIDDEN_CONTENT_PATTERNS = [
  { label: 'Supabase secret key', regex: /\bsb_secret_[A-Za-z0-9_-]{12,}/ },
  { label: 'Private key block', regex: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'Hardcoded fallback secret', regex: /voxboard-dev-enterprise-secret-2026/ },
  { label: 'Live Stripe secret key', regex: /\bsk_live_[A-Za-z0-9]{16,}/ },
  { label: 'AWS access key', regex: /\bAKIA[0-9A-Z]{16}\b/ },
];

function getFilesToScan(stagedOnly) {
  const args = stagedOnly
    ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR']
    : ['ls-files'];
  const out = execFileSync('git', args, { encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

const stagedOnly = process.argv.includes('--staged');
const files = getFilesToScan(stagedOnly);
const violations = [];

for (const rel of files) {
  if (rel === 'scripts/secret-scan.mjs') continue;
  if (FORBIDDEN_FILE_PATTERNS.some((re) => re.test(rel))) {
    violations.push(`${rel}: forbidden sensitive file`);
    continue;
  }
  const full = path.resolve(process.cwd(), rel);
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) continue;
  const stat = fs.statSync(full);
  if (stat.size > 1_500_000) continue; // skip large media assets
  const text = fs.readFileSync(full, 'utf8');
  for (const rule of FORBIDDEN_CONTENT_PATTERNS) {
    if (rule.regex.test(text)) {
      violations.push(`${rel}: detected ${rule.label}`);
    }
  }
}

if (violations.length > 0) {
  console.error('Secret scan failed:');
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`Secret scan passed (${files.length} ${stagedOnly ? 'staged' : 'tracked'} files checked).`);
