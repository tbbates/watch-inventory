import assert from 'node:assert/strict';
import test from 'node:test';
// Test owner of every category.
const allOwned = new Proxy({}, { get: () => 'owner' }) as any;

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

test('suggestion schemas: uuid category, title and note limits', async () => {
  const { schemas } = await import('../lib/mcp/tools.ts');
  const category_id = '10000000-0000-0000-0000-0000000000a1';
  assert.equal(schemas.profile.safeParse({ category_id }).success, true);
  assert.equal(schemas.profile.safeParse({ category_id: 'nope' }).success, false);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: 'Gustave Loiseau' }).success, true);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: '  ' }).success, false);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: 'x'.repeat(161) }).success, false);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: 'x', note: 'y'.repeat(12001) }).success, false);
});

test('suggest_similar prompt names the category and both tools', async () => {
  const { toolNames } = await import('../lib/mcp/tools.ts');
  const { suggestPromptText } = await import('../lib/assistants.ts');
  const text = suggestPromptText('Paintings');
  assert.ok(text.includes('"Paintings"'));
  assert.ok(text.includes('collection_profile') && text.includes('add_wishlist_item'));
  assert.ok(toolNames.includes('collection_profile') && toolNames.includes('add_wishlist_item'));
});

const fieldRows = [
  { id: 'f1', category_id: 'c', label: 'Reference', field_type: 'text', options: null, position: 0, required: false },
  { id: 'f2', category_id: 'c', label: 'Purchase price', field_type: 'money', options: null, position: 1, required: false },
  { id: 'f3', category_id: 'c', label: 'Box', field_type: 'boolean', options: null, position: 2, required: false },
  { id: 'f4', category_id: 'c', label: 'Dial', field_type: 'select', options: ['Black', 'Blue'], position: 3, required: false },
] as const;

test('fieldsForm maps labels to the web form shape', async () => {
  const { fieldsForm } = await import('../lib/mcp/tools.ts');
  const form = fieldsForm(fieldRows as never, ' Black Bay 58 ', [
    { field: 'reference', value: '79030N' }, { field: ' PURCHASE PRICE ', value: '3900', currency: 'usd' },
    { field: 'Box', value: 'true' }, { field: 'Dial', value: 'Blue' },
  ]);
  assert.equal(form.get('title'), 'Black Bay 58');
  assert.equal(form.get('f1'), '79030N');
  assert.equal(form.get('f2'), '3900');
  assert.equal(form.get('f2_currency'), 'usd');
  assert.equal(form.get('f3'), 'on');
  assert.equal(form.get('f4'), 'Blue');
  assert.equal(fieldsForm(fieldRows as never, 'x', [{ field: 'Box', value: 'false' }]).has('f3'), false);
});

test('fieldsForm explains unknown, repeated and bad values', async () => {
  const { fieldsForm, fieldList } = await import('../lib/mcp/tools.ts');
  assert.equal(fieldList(fieldRows as never), 'Reference; Purchase price; Box; Dial (Black, Blue)');
  assert.throws(() => fieldsForm(fieldRows as never, 'x', [{ field: 'Caliber', value: '1' }]),
    /No field named "Caliber"\. Fields: Reference; Purchase price; Box; Dial \(Black, Blue\)\./);
  assert.throws(() => fieldsForm(fieldRows as never, 'x', [{ field: 'Dial', value: 'Blue' }, { field: 'dial', value: 'Black' }]), /given twice/);
  assert.throws(() => fieldsForm(fieldRows as never, 'x', [{ field: 'Box', value: 'yes' }]), /true or false/);
});

test('inbox tool schemas and move targets', async () => {
  const { schemas, toMoveTarget } = await import('../lib/mcp/tools.ts');
  const id = '10000000-0000-0000-0000-0000000000a1';
  assert.equal(schemas.importUrls.safeParse({ urls: Array(6).fill('https://x.test/a.jpg') }).success, false);
  assert.equal(schemas.inbox.safeParse({ limit: 11 }).success, false);
  assert.equal(schemas.move.safeParse({ photo_ids: Array(21).fill(id), target: { item_id: id } }).success, false);
  assert.equal(schemas.owned.safeParse({ category_id: id, title: 'x', status: 'sold' }).success, false);
  assert.equal(schemas.owned.parse({ category_id: id, title: 'x' }).status, 'owned');
  const target = (t: unknown) => toMoveTarget(schemas.move.parse({ photo_ids: [id], target: t }).target);
  assert.deepEqual(target({ item_id: id }), { kind: 'photos', item_id: id });
  assert.deepEqual(target({ item_id: id, as: 'attachment' }), { kind: 'attachment', item_id: id });
  assert.deepEqual(target({ item_id: id, entry_id: id }), { kind: 'journal', item_id: id, entry_id: id });
  assert.deepEqual(target({ post_id: id }), { kind: 'blog', post_id: id });
});

const ID = '10000000-0000-0000-0000-0000000000a1';
const owner = { user_id: 'u', email: 'o@x.test', role: 'owner', access: allOwned };

// Chainable fake: every call returns itself, awaiting yields the table's result.
function fakeDb(results: Record<string, { data?: unknown; error?: { code: string; message: string } | null }>, calls: string[] = []) {
  const chain = (name: string): unknown => new Proxy({}, {
    get: (_t, key) => key === 'then'
      ? (ok: (v: unknown) => void) => ok({ data: null, error: null, ...results[name] })
      : () => chain(name),
  });
  return { from: (t: string) => { calls.push(t); return chain(t); }, rpc: (n: string) => { calls.push(n); return chain(n); } };
}

test('add_owned_item: later-step failure returns item_id with a warning', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const db = fakeDb({
    category_fields: { data: [{ id: 'f1', category_id: ID, label: 'Reference', field_type: 'text', options: null, position: 0, required: false }] },
    items: { data: { id: ID } },
    item_values: { error: { code: 'XX000', message: 'boom' } },
  });
  const out = await tools.add_owned_item({ db, member: owner, origin: 'https://zs.test' } as never,
    { category_id: ID, title: 'BB58', status: 'owned', fields: [{ field: 'Reference', value: '79030N' }] } as never) as Record<string, unknown>;
  assert.equal(out.item_id, ID);
  assert.match(String(out.warning), /Don't add it again/);
});

test('add_owned_item: insert failure before the item still throws', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const db = fakeDb({ category_fields: { data: [] }, items: { error: { code: 'XX000', message: 'boom' } } });
  await assert.rejects(tools.add_owned_item({ db, member: owner, origin: 'https://zs.test' } as never,
    { category_id: ID, title: 'BB58', status: 'owned' } as never), /Couldn't add to this category/);
});

test('move target: malformed targets are rejected, valid ones parse', async () => {
  const { schemas } = await import('../lib/mcp/tools.ts');
  const parse = (target: unknown) => schemas.move.safeParse({ photo_ids: [ID], target }).success;
  assert.equal(parse({ item_id: ID, as: 'bogus' }), false);
  assert.equal(parse({ item_id: ID, post_id: ID }), false);
  assert.equal(parse({ item_id: ID, extra: 1 }), false);
  assert.equal(parse({ item_id: ID }), true);
  assert.equal(parse({ item_id: ID, as: 'attachment' }), true);
  assert.equal(parse({ item_id: ID, entry_id: ID }), true);
  assert.equal(parse({ post_id: ID }), true);
});

test('import_photos_from_urls refuses private and http addresses before any io', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const calls: string[] = [];
  const db = fakeDb({}, calls);
  const out = await tools.import_photos_from_urls({ db, member: owner, origin: 'https://zs.test' } as never,
    { urls: ['https://127.0.0.1/a.jpg', 'http://x.test/a.jpg'] }) as { results: { saved: boolean; reason: string }[] };
  assert.deepEqual(out.results.map((r) => r.saved), [false, false]);
  assert.match(out.results[0].reason, /not public/);
  assert.match(out.results[1].reason, /https/);
  assert.deepEqual(calls, []);
});

test('connector text never assumes the collection is watches', async () => {
  const { instructions, definitions } = await import('../lib/mcp/tools.ts');
  for (const text of [instructions, ...definitions.map((d) => d.description)]) assert.ok(!/\bwatch/i.test(text), text);
});

test('merge_items: schema, destructive and not idempotent', async () => {
  const { schemas, definitions } = await import('../lib/mcp/tools.ts');
  const keep_item_id = '10000000-0000-0000-0000-00000000000a';
  const drop_item_id = '10000000-0000-0000-0000-00000000000d';
  assert.deepEqual(schemas.merge.parse({ keep_item_id, drop_item_id }).take_from_drop, []);
  assert.equal(schemas.merge.safeParse({ keep_item_id, drop_item_id: 'x' }).success, false);
  assert.equal(schemas.merge.safeParse({ keep_item_id, drop_item_id, take_from_drop: ['x'.repeat(101)] }).success, false);
  const def = definitions.find((d) => d.name === 'merge_items');
  assert.ok(def);
  assert.deepEqual(def.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
});

test('merge_items maps labels to picks and calls merge_items', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const K = '10000000-0000-0000-0000-00000000000a';
  const D = '10000000-0000-0000-0000-00000000000d';
  const rows: Record<string, unknown> = {
    items: { id: K, title: 'Keep', category_id: 'A', categories: { name: 'Things' } },
    category_fields: [{ id: 'f1', category_id: 'A', label: 'Dial color', field_type: 'text', options: null, position: 0, required: false }],
  };
  // Every builder call returns the chain; awaiting it yields the table's rows.
  const chain = (table: string): any => new Proxy({}, {
    get: (_, key) => key === 'then' ? (resolve: (v: unknown) => void) => resolve({ data: rows[table], error: null }) : () => chain(table),
  });
  const calls: unknown[] = [];
  const db = { from: chain, rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: K, error: null }; } };
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: allOwned } as any;
  const out = await tools.merge_items({ db: db as any, member: owner, origin: 'https://z.test' },
    { keep_item_id: K, drop_item_id: D, take_from_drop: ['dial color', 'title'] });
  assert.deepEqual(calls, [['merge_items', { p_keep: K, p_drop: D, p_picks: { title: 'drop', fields: { f1: 'drop' } } }]]);
  assert.equal(out.item_id, K);
  assert.equal(out.merged, D);
  assert.match(out.link, new RegExp(`^https://z.test/c/A/${K}`));
  await assert.rejects(tools.merge_items({ db: db as any, member: owner, origin: 'https://z.test' },
    { keep_item_id: K, drop_item_id: D, take_from_drop: ['Strap'] }), /No detail named "Strap"/);
  const viewer = { user_id: 'v', email: 'v', role: 'member', access: { A: 'viewer' } } as any;
  await assert.rejects(tools.merge_items({ db: db as any, member: viewer, origin: 'https://z.test' },
    { keep_item_id: K, drop_item_id: D, take_from_drop: [] }), /edit access/);
});

test('fillFromEntries fills blank, skips set, rejects bad entries', async () => {
  const { fillFromEntries } = await import('../lib/mcp/tools.ts');
  const out = fillFromEntries(fieldRows as never, [{ field_id: 'f1', value_text: 'old' }], [
    { field: 'reference', value: 'new' },
    { field: 'Purchase price', value: '3900', currency: 'usd' },
    { field: 'Box', value: 'false' },
    { field: 'Caliber', value: '1' },
    { field: 'box', value: 'true' },
    { field: 'Dial', value: 'Green' },
  ]);
  assert.deepEqual(out.filled, ['Purchase price', 'Box']);
  assert.deepEqual(out.skipped, ['Reference']);
  assert.deepEqual(out.rows, [
    { field_id: 'f2', value_number: '3900', value_currency: 'USD' },
    { field_id: 'f3', value_bool: false },
  ]);
  assert.deepEqual(out.rejected.map((r) => r.field), ['Caliber', 'box', 'Dial']);
  assert.match(out.rejected[0].reason, /No field named "Caliber"/);
  assert.match(out.rejected[1].reason, /given twice/);
  assert.match(out.rejected[2].reason, /valid Dial/);
});

test('fillFromEntries rejects bad money, booleans and empty text', async () => {
  const { fillFromEntries } = await import('../lib/mcp/tools.ts');
  const out = fillFromEntries(fieldRows as never, [], [
    { field: 'Purchase price', value: '3900' }, { field: 'Box', value: 'yes' }, { field: 'Reference', value: ' ' },
  ]);
  assert.deepEqual(out.rows, []);
  assert.match(out.rejected[0].reason, /three-letter currency/);
  assert.match(out.rejected[1].reason, /true or false/);
  assert.match(out.rejected[2].reason, /No value given/);
});

test('fill_item_fields: read-only member refused before reading values', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const calls: string[] = [];
  const db = fakeDb({ items: { data: { id: ID, title: 'BB58', category_id: ID, categories: { name: 'Watches' } } } }, calls);
  const viewer = { user_id: 'v', email: 'v@x.test', role: 'member', access: { [ID]: 'viewer' } };
  await assert.rejects(tools.fill_item_fields({ db, member: viewer, origin: 'https://zs.test' } as never,
    { item_id: ID, fields: [{ field: 'Reference', value: '1' }] }), /read-only/);
  assert.deepEqual(calls, ['items']);
});

test('fill_item_fields inserts only blank values and reports each field', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const calls: string[] = [];
  const db = fakeDb({
    items: { data: { id: ID, title: 'BB58', category_id: ID, categories: { name: 'Watches' } } },
    category_fields: { data: fieldRows },
    item_values: { data: [{ field_id: 'f1', value_text: 'old' }] },
  }, calls);
  const out = await tools.fill_item_fields({ db, member: owner, origin: 'https://zs.test' } as never,
    { item_id: ID, fields: [{ field: 'Reference', value: 'x' }, { field: 'Dial', value: 'Blue' }] }) as Record<string, unknown>;
  assert.deepEqual(out.filled, ['Dial']);
  assert.deepEqual(out.skipped, ['Reference']);
  assert.equal(out.link, `https://zs.test/c/${ID}/${ID}#journal`);
  assert.equal(calls.filter((c) => c === 'item_values').length, 2);
});

test('fill schema limits entries', async () => {
  const { schemas, toolNames } = await import('../lib/mcp/tools.ts');
  assert.equal(schemas.fill.safeParse({ item_id: ID, fields: [] }).success, false);
  assert.equal(schemas.fill.safeParse({ item_id: ID, fields: Array(51).fill({ field: 'a', value: 'b' }) }).success, false);
  assert.ok(toolNames.includes('fill_item_fields'));
});

test('add_item_part: viewer refused; editor links and gets the setup link', async () => {
  const { tools, schemas, toolNames } = await import('../lib/mcp/tools.ts');
  const row = { data: { id: ID, title: 'Setup', category_id: ID, categories: { name: 'Setups' } } };
  const viewer = { user_id: 'v', email: 'v@x.test', role: 'member', access: { [ID]: 'viewer' } };
  const calls: string[] = [];
  await assert.rejects(tools.add_item_part({ db: fakeDb({ items: row }, calls), member: viewer, origin: 'https://zs.test' } as never,
    { setup_id: ID, part_id: ID }), /read-only/);
  assert.ok(!calls.includes('item_parts'));

  const dup = { error: { code: '23505', message: 'duplicate' } };
  const out = await tools.add_item_part({ db: fakeDb({ items: row, item_parts: dup }), member: owner, origin: 'https://zs.test' } as never,
    { setup_id: ID, part_id: ID }) as Record<string, unknown>;
  assert.deepEqual(out, { setup: 'Setup', part: 'Setup', link: `https://zs.test/c/${ID}/${ID}#parts` });
  assert.equal(schemas.part.safeParse({ setup_id: ID, part_id: 'x' }).success, false);
  assert.ok(toolNames.includes('add_item_part'));
});
