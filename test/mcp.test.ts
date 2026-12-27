import assert from 'node:assert/strict';
import test from 'node:test';

test('write schemas: 12,000 characters, Plaud source shape, dates', async () => {
  const { schemas } = await import('../lib/mcp/tools.ts');
  const item_id = '10000000-0000-0000-0000-0000000000a1';
  assert.equal(schemas.create.safeParse({ item_id, body: 'x'.repeat(12000) }).success, true);
  assert.equal(schemas.create.safeParse({ item_id, body: 'x'.repeat(12001) }).success, false);
  assert.equal(schemas.create.safeParse({ item_id, body: '   ' }).success, false);
  assert.equal(schemas.create.safeParse({ item_id: 'nope', body: 'x' }).success, false);
  const source = { kind: 'plaud', recording_id: 'f_abc', recorded_at: '2026-12-20T09:30:00Z', duration_ms: 60000, title: 'Morning' };
  assert.equal(schemas.create.safeParse({ item_id, body: 'x', source, entry_date: '2026-12-20T09:30:00Z' }).success, true);
  assert.equal(schemas.create.safeParse({ item_id, body: 'x', source: { ...source, kind: 'zoom' } }).success, false);
  assert.equal(schemas.create.safeParse({ item_id, body: 'x', source: { ...source, recording_id: 'r'.repeat(65) } }).success, false);
  assert.equal(schemas.create.safeParse({ item_id, body: 'x', source: { ...source, recorded_at: 'yesterday' } }).success, false);
  assert.equal(schemas.append.safeParse({ entry_id: item_id, text: 'x'.repeat(11999) }).success, true);
  assert.equal(schemas.append.safeParse({ entry_id: item_id, text: 'x'.repeat(12001) }).success, false);
  assert.equal(schemas.tags.safeParse({ item_id, tags: Array(11).fill('a') }).success, false);
  assert.equal(schemas.link.safeParse({ entry_id: item_id, url: 'javascript:alert(1)', label: 'x' }).success, false);
  assert.equal(schemas.link.safeParse({ entry_id: item_id, url: 'https://example.test/a', label: 'Manual' }).success, true);
  assert.equal(schemas.search.safeParse({ query: 'speed', limit: 26 }).success, false);
  assert.equal(schemas.find.safeParse({ query: 'speed', limit: 25 }).success, true);
});

test('appendFits checks the combined length with the blank line', async () => {
  const { appendFits } = await import('../lib/mcp/tools.ts');
  assert.equal(appendFits('a'.repeat(5000), 'b'.repeat(6998)), true);
  assert.equal(appendFits('a'.repeat(5000), 'b'.repeat(6999)), false);
});

test('plainSnippet turns marked HTML into readable text', async () => {
  const { plainSnippet } = await import('../lib/mcp/tools.ts');
  assert.equal(plainSnippet('<mark>311.30</mark> &amp; &lt;b&gt; &quot;x&quot;'), '**311.30** & <b> "x"');
});

test('links point at the item journal and the entry', async () => {
  const { itemLink, entryLink } = await import('../lib/mcp/tools.ts');
  assert.equal(itemLink('https://zs.test', 'c', 'i'), 'https://zs.test/c/c/i#journal');
  assert.equal(entryLink('https://zs.test', 'c', 'i', 'e'), 'https://zs.test/c/c/i#entry-e');
});
