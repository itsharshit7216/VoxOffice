import { assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { signHs256Jwt, verifyHs256Jwt } from '../_shared/jwt.ts';
import { hashPasscode, verifyPasscode } from '../_shared/passcode.ts';
import { handlePreflight, isOriginAllowed, timingSafeEqualStr } from '../_shared/security.ts';

Deno.test('CORS allowlist accepts production, git-branch, hash URLs, and blocks attackers', () => {
  assertEquals(isOriginAllowed('https://voxoffice-sable.vercel.app'), true);
  assertEquals(
    isOriginAllowed('https://voxoffice-git-main-itsharshit7216-9798s-projects.vercel.app'),
    true
  );
  assertEquals(
    isOriginAllowed('https://voxoffice-rg73y9kua-itsharshit7216-9798s-projects.vercel.app'),
    true
  );
  assertEquals(isOriginAllowed('https://evil-attacker.vercel.app'), false);
  assertEquals(isOriginAllowed('https://voxoffice-evil.vercel.app'), false);
});

Deno.test('handlePreflight returns 204 for allowed origin and 403 for attacker origin', () => {
  const ok = handlePreflight(
    new Request('https://example.com', {
      method: 'OPTIONS',
      headers: { Origin: 'https://voxoffice-sable.vercel.app' },
    })
  );
  assertEquals(ok?.status, 204);
  assertEquals(
    ok?.headers.get('access-control-allow-origin'),
    'https://voxoffice-sable.vercel.app'
  );

  const blocked = handlePreflight(
    new Request('https://example.com', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-attacker.vercel.app' },
    })
  );
  assertEquals(blocked?.status, 403);
});

Deno.test('timingSafeEqualStr compares strings safely', () => {
  assertEquals(timingSafeEqualStr('abc123', 'abc123'), true);
  assertEquals(timingSafeEqualStr('abc123', 'abc124'), false);
  assertEquals(timingSafeEqualStr('short', 'longer'), false);
});

Deno.test('PBKDF2 passcode hashing uses unique salts and verifies accurately', async () => {
  const h1 = await hashPasscode('Meeting!2026');
  const h2 = await hashPasscode('Meeting!2026');
  assertEquals(h1.startsWith('pbkdf2$120000$'), true);
  assertEquals(h1 !== h2, true);
  assertEquals(await verifyPasscode('Meeting!2026', h1), true);
  assertEquals(await verifyPasscode('WrongPass', h1), false);
});

Deno.test('JWT signing fails closed without secret and validates HS256 tokens', async () => {
  const prev = Deno.env.get('VOXBOARD_SECRET');
  try {
    Deno.env.delete('VOXBOARD_SECRET');
    await assertRejects(() => signHs256Jwt({ userId: 'u1' }));

    Deno.env.set('VOXBOARD_SECRET', 'deno-ci-test-secret-at-least-32-chars-long');
    const tok = await signHs256Jwt({ userId: 'u1', role: 'HOST' }, 60);
    const verified = await verifyHs256Jwt(tok);
    assertEquals(verified?.userId, 'u1');
    assertEquals(await verifyHs256Jwt(`${tok.slice(0, -2)}aa`), null);
  } finally {
    if (prev !== undefined) Deno.env.set('VOXBOARD_SECRET', prev);
    else Deno.env.delete('VOXBOARD_SECRET');
  }
});
