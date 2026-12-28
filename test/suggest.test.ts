import assert from 'node:assert/strict';
import test from 'node:test';

const field = (id: string, label: string, field_type: string) =>
  ({ id, category_id: 'c', label, field_type, options: null, position: 0, required: false }) as never;
const item = (id: string, title: string, status: string) => ({ id, category_id: 'c', title, created_at: '', status }) as never;
const profile = { category: 'Paintings', held: [{ title: 'Water Lilies', details: {}, tags: [] }], wishlist: ['Haystacks'], dismissed: ['Old Pick'] };
const pick = (name: string, source_url = 'https://example.test/a') => ({ name, reason: 'Similar light.', source_url });

test('buildProfile keeps held text and select values, wishlist titles and dismissals', async () => {
  const { buildProfile } = await import('../lib/suggest.ts');
  const fields = [field('f1', 'Artist', 'text'), field('f2', 'Style', 'select'), field('f3', 'Price', 'money'), field('f4', 'Bought', 'date')];
  const items = [item('i1', 'Water Lilies', 'owned'), item('i2', 'Sold One', 'sold'), item('i3', 'Haystacks', 'wishlist'), item('i4', 'Loaned', 'loaned')];
  const values = [
    { item_id: 'i1', field_id: 'f1', value_text: 'Monet' }, { item_id: 'i1', field_id: 'f2', value_text: 'Impressionism' },
    { item_id: 'i1', field_id: 'f3', value_number: '5000', value_currency: 'USD' }, { item_id: 'i1', field_id: 'f4', value_date: '2020-01-01' },
  ] as never[];
  const result = buildProfile('Paintings', fields, items, values, new Map([['i1', ['garden']]]), ['Old Pick']);
  assert.deepEqual(result, {
    category: 'Paintings',
    held: [{ title: 'Water Lilies', details: { Artist: 'Monet', Style: 'Impressionism' }, tags: ['garden'] },
      { title: 'Loaned', details: {}, tags: [] }],
    wishlist: ['Haystacks'],
    dismissed: ['Old Pick'],
  });
});

test('itemsHash ignores order and changes with held, wishlist and dismissals', async () => {
  const { itemsHash } = await import('../lib/suggest.ts');
  const a = [item('i1', 'A', 'owned'), item('i2', 'B', 'wishlist')];
  const base = itemsHash(a, ['X']);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(itemsHash([...a].reverse(), [' x ']), base);
  assert.notEqual(itemsHash([...a, item('i3', 'C', 'owned')], ['X']), base);
  assert.notEqual(itemsHash([item('i1', 'A', 'owned'), item('i2', 'B', 'owned')], ['X']), base);
  assert.notEqual(itemsHash(a, ['X', 'Y']), base);
  assert.equal(itemsHash([...a, item('i9', 'Gone', 'sold')], ['X']), base);
});

test('filterSuggestions drops held, wishlisted, dismissed, duplicates and bad links', async () => {
  const { filterSuggestions } = await import('../lib/suggest.ts');
  const list = [pick('Gustave Loiseau'), pick(' water lilies '), pick('HAYSTACKS'), pick('old pick'),
    pick('gustave  loiseau'), pick('No Link', 'javascript:alert(1)'), pick('Blank', ''), pick('Henri Le Sidaner')];
  assert.deepEqual(filterSuggestions(list, profile).map((s) => s.name), ['Gustave Loiseau', 'Henri Le Sidaner']);
});

test('parseSuggestions reads the JSON object and rejects anything else', async () => {
  const { parseSuggestions } = await import('../lib/suggest.ts');
  const reply = 'Here you go:\n{"suggestions":[{"name":" Loiseau ","reason":"Light.","source_url":"https://x.test"}]}\nEnjoy.';
  assert.deepEqual(parseSuggestions(reply), [{ name: 'Loiseau', reason: 'Light.', source_url: 'https://x.test' }]);
  assert.equal(parseSuggestions('no json here'), null);
  assert.equal(parseSuggestions('{"suggestions": "nope"}'), null);
  assert.equal(parseSuggestions('{"suggestions":[{"name":"","reason":"r","source_url":"https://x.test"}]}'), null);
  assert.equal(parseSuggestions('{broken'), null);
  const braces = 'Searched {3 sites}. {"suggestions":[{"name":"A","reason":"r","source_url":"https://x.test"}]}';
  assert.deepEqual(parseSuggestions(braces), [{ name: 'A', reason: 'r', source_url: 'https://x.test' }]);
  const eleven = JSON.stringify({ suggestions: Array.from({ length: 11 }, (_, i) => ({ name: `N${i}`, reason: 'r', source_url: 'https://x.test' })) });
  assert.equal(parseSuggestions(eleven)?.length, 11);
});

test('decideRun: no cache runs, recent run waits, same hash reuses, new hash runs', async () => {
  const { decideRun, RERUN_MS } = await import('../lib/suggest.ts');
  const now = Date.parse('2026-12-28T12:00:00Z');
  const recent = new Date(now - RERUN_MS + 1000).toISOString();
  const old = new Date(now - RERUN_MS - 1000).toISOString();
  assert.equal(decideRun(null, 'h', now), 'run');
  assert.equal(decideRun({ items_hash: 'other', created_at: recent }, 'h', now), 'wait');
  assert.equal(decideRun({ items_hash: 'h', created_at: old }, 'h', now), 'cached');
  assert.equal(decideRun({ items_hash: 'other', created_at: old }, 'h', now), 'run');
});

test('suggestionPrompt carries the profile and the reply shape', async () => {
  const { suggestionPrompt } = await import('../lib/suggest.ts');
  const text = suggestionPrompt(profile);
  assert.ok(text.includes('"Water Lilies"'));
  assert.ok(text.includes('"Old Pick"'));
  assert.ok(text.includes('{"suggestions":['));
  assert.ok(text.includes('web search'));
});

test('suggestionsPanel hides for viewers without a cache and offers the button to editors', async () => {
  const { suggestionsPanel } = await import('../lib/views.ts');
  const base = { categoryId: 'c1', editable: false, enabled: true, needsKey: false, suggestions: null, note: '' };
  assert.equal(suggestionsPanel(base), '');
  assert.equal(suggestionsPanel({ ...base, editable: true, enabled: false }), '');
  const editor = suggestionsPanel({ ...base, editable: true });
  assert.ok(editor.includes('id="suggestions"'));
  assert.ok(editor.includes('data-hx-post="/c/c1/suggestions"'));
  assert.ok(editor.includes('Suggest similar'));
});

test('suggestionsPanel escapes suggestions and shows actions only to editors', async () => {
  const { suggestionsPanel } = await import('../lib/views.ts');
  const evil = { name: '<script>x</script>', reason: 'A "quote"', source_url: 'https://x.test/?a=1&b=2' };
  const viewer = suggestionsPanel({ categoryId: 'c1', editable: false, enabled: true, needsKey: false, suggestions: [evil], note: '' });
  assert.ok(viewer.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!viewer.includes('<script>'));
  assert.ok(viewer.includes('href="https://x.test/?a=1&amp;b=2"'));
  assert.ok(!viewer.includes('/suggestions/wishlist'));
  const editor = suggestionsPanel({ categoryId: 'c1', editable: true, enabled: true, needsKey: false, suggestions: [evil], note: 'Added it.' });
  assert.ok(editor.includes('/c/c1/suggestions/wishlist') && editor.includes('/c/c1/suggestions/dismiss'));
  assert.ok(editor.includes('Refresh suggestions'));
  assert.ok(editor.includes('Added it.'));
});

test('suggestionsPanel points editors without a key to the AI provider page', async () => {
  const { suggestionsPanel } = await import('../lib/views.ts');
  const html = suggestionsPanel({ categoryId: 'c1', editable: true, enabled: false, needsKey: true, suggestions: null, note: '' });
  assert.ok(html.includes('href="/ai"'));
  assert.ok(!html.includes('data-hx-post="/c/c1/suggestions"'));
  assert.equal(suggestionsPanel({ categoryId: 'c1', editable: false, enabled: false, needsKey: true, suggestions: null, note: '' }), '');
});
