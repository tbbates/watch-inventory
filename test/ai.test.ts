import assert from 'node:assert/strict';
import test from 'node:test';

const secret = Buffer.alloc(32, 7).toString('base64');
const other = Buffer.alloc(32, 9).toString('base64');
const user = '00000000-0000-0000-0000-000000000001';

test('encryptKey round-trips and never stores the key in the clear', async () => {
  const { encryptKey, decryptKey } = await import('../lib/ai-keys.ts');
  const stored = encryptKey('sk-test-abcd1234', user, secret);
  assert.match(stored, /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!stored.includes('abcd1234'));
  assert.notEqual(encryptKey('sk-test-abcd1234', user, secret), stored);
  assert.equal(decryptKey(stored, user, secret), 'sk-test-abcd1234');
});

test('decryptKey fails on tamper, another user, another secret or junk', async () => {
  const { encryptKey, decryptKey } = await import('../lib/ai-keys.ts');
  const stored = encryptKey('sk-test-abcd1234', user, secret);
  const [v, iv, tag, data] = stored.split(':');
  const flipped = Buffer.from(data, 'base64');
  flipped[0] ^= 1;
  assert.throws(() => decryptKey([v, iv, tag, flipped.toString('base64')].join(':'), user, secret));
  assert.throws(() => decryptKey(stored, '00000000-0000-0000-0000-000000000002', secret));
  assert.throws(() => decryptKey(stored, user, other));
  assert.throws(() => decryptKey('v2:a:b:c', user, secret));
  assert.throws(() => decryptKey('nonsense', user, secret));
});

test('a secret that is not 32 bytes is refused', async () => {
  const { encryptKey } = await import('../lib/ai-keys.ts');
  assert.throws(() => encryptKey('k', user, Buffer.alloc(16).toString('base64')), /AI_KEYS_SECRET/);
  assert.throws(() => encryptKey('k', user, ''), /AI_KEYS_SECRET/);
});

test('keyHint shows only the last 4 characters', async () => {
  const { keyHint } = await import('../lib/ai-keys.ts');
  assert.equal(keyHint('  sk-test-abcd1234 '), '1234');
  assert.equal(keyHint('ab'), 'ab');
});

test('decryptKey refuses a shortened auth tag', async () => {
  const { encryptKey, decryptKey } = await import('../lib/ai-keys.ts');
  const [v, iv, tag, data] = encryptKey('sk-test-abcd1234', user, secret).split(':');
  const short = Buffer.from(tag, 'base64').subarray(0, 4).toString('base64');
  assert.throws(() => decryptKey([v, iv, short, data].join(':'), user, secret));
});

test('providers: fixed models, xAI through its own base URL, safe name check', async () => {
  const { providers, isProvider } = await import('../lib/ai-providers.ts');
  assert.deepEqual(Object.keys(providers).sort(), ['anthropic', 'openai', 'xai']);
  assert.equal(providers.anthropic.model, 'claude-opus-5-5');
  assert.equal(providers.openai.model, 'gpt-6.3-astra');
  assert.equal(providers.xai.model, 'grok-4.7');
  assert.equal(providers.xai.baseURL, 'https://api.x.ai/v1');
  assert.equal(providers.openai.baseURL, undefined);
  assert.equal(isProvider('openai'), true);
  assert.equal(isProvider('gemini'), false);
  assert.equal(isProvider('toString'), false);
  assert.equal(isProvider('__proto__'), false);
});

test('keyCheckMessage names the provider and never echoes a key', async () => {
  const { keyCheckMessage } = await import('../lib/ai-providers.ts');
  assert.match(keyCheckMessage('ok', 'openai'), /OpenAI \(ChatGPT\) key saved/);
  assert.match(keyCheckMessage('bad_key', 'xai'), /xAI \(Grok\) did not accept that key/);
  assert.match(keyCheckMessage('no_model', 'anthropic'), /claude-opus-5-5/);
  assert.match(keyCheckMessage('unreachable', 'openai'), /couldn't reach OpenAI/i);
});

test('aiSettings shows the provider and hint, never a key field value', async () => {
  const { aiSettings } = await import('../lib/views.ts');
  const empty = aiSettings(null, true);
  assert.ok(empty.includes('name="provider"') && empty.includes('name="api_key"') && empty.includes('type="password"'));
  assert.ok(empty.includes('action="/ai/save"') && !empty.includes('action="/ai/remove"'));
  const saved = aiSettings({ provider: 'xai', key_hint: '<b>9' }, true, 'xAI (Grok) key saved.');
  assert.ok(saved.includes('xAI (Grok) key ending &lt;b&gt;9'));
  assert.ok(saved.includes('action="/ai/remove"'));
  assert.ok(saved.includes('xAI (Grok) key saved.'));
  assert.ok(!/name="api_key"[^>]*value="[^"]/.test(saved));
  assert.ok(aiSettings(null, false).includes('not set up'));
});

test('checkResult maps provider statuses to key check results', async () => {
  const { checkResult } = await import('../lib/ai-providers.ts');
  assert.equal(checkResult(401, 'anthropic'), 'bad_key');
  assert.equal(checkResult(403, 'openai'), 'bad_key');
  assert.equal(checkResult(400, 'xai'), 'bad_key');
  assert.equal(checkResult(400, 'openai'), 'unreachable');
  assert.equal(checkResult(404, 'xai'), 'no_model');
  assert.equal(checkResult(500, 'anthropic'), 'unreachable');
  assert.equal(checkResult(undefined, 'openai'), 'unreachable');
});
