import assert from 'node:assert/strict';
import test from 'node:test';

// Link scanners open email links; only a form post may spend the token.
test('opening an email link shows a Continue form and spends nothing', async () => {
  const { authGet } = await import('../lib/auth.ts');
  const url = new URL('https://zs.test/auth/confirm?recovery=1&token_hash=abc"<x&type=recovery');
  const res = (await authGet(new Request(url), url))!;
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.match(body, /<form method="post" action="\/auth\/confirm"/);
  assert.match(body, /name="token_hash" value="abc&quot;&lt;x"/);
  assert.match(body, /name="type" value="recovery"/);
  assert.match(body, /<button class="button">Continue<\/button>/);
});

test('an unknown link type gets no form', async () => {
  const { authGet } = await import('../lib/auth.ts');
  const url = new URL('https://zs.test/auth/confirm?token_hash=abc&type=magiclink');
  const res = await authGet(new Request(url), url).catch(() => null);
  assert.doesNotMatch(await res?.text() ?? '', /token_hash/);
});

test('a disabled account is told so at sign-in', async () => {
  const { signInError } = await import('../lib/auth.ts');
  assert.equal(signInError('user_banned'), 'This account is disabled.');
  assert.equal(signInError('invalid_credentials'), 'Sign-in failed. Check your email and password.');
  assert.equal(signInError(undefined), 'Sign-in failed. Check your email and password.');
});
