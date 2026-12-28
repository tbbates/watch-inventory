import assert from 'node:assert/strict';
import test from 'node:test';

const K = '10000000-0000-0000-0000-00000000000a';
const D = '10000000-0000-0000-0000-00000000000d';
const fields = [
  { id: 'f1', category_id: 'A', label: 'Dial color', field_type: 'text', options: null, position: 0, required: false },
  { id: 'f2', category_id: 'A', label: 'Reference', field_type: 'text', options: null, position: 1, required: false },
] as any[];
const cat = { id: 'A', name: 'Things', icon_path: null, icon_title: null, hide_name: false, position: 0 } as any;

test('picksFromForm turns radio item ids into keep and drop', async () => {
  const { picksFromForm } = await import('../lib/merge.ts');
  const form = new FormData();
  form.set('pick:title', D);
  form.set('pick:f1', K);
  form.set('pick:f2', 'junk');
  assert.deepEqual(picksFromForm(form, K, D, fields), { title: 'drop', fields: { f1: 'keep' } });
});

test('picksFromLabels maps detail labels, title and status; unknown labels refused', async () => {
  const { picksFromLabels } = await import('../lib/merge.ts');
  assert.deepEqual(picksFromLabels([' dial COLOR', 'Status'], fields), { status: 'drop', fields: { f1: 'drop' } });
  assert.deepEqual(picksFromLabels([], fields), { fields: {} });
  assert.throws(() => picksFromLabels(['Strap'], fields), /No detail named "Strap"/);
});

test('compare page lists only differing details and defaults to the filled side', async () => {
  const { mergeComparePage } = await import('../lib/views.ts');
  const a = { id: K, category_id: 'A', title: 'Keep <1>', created_at: '', status: 'owned' } as any;
  const b = { id: D, category_id: 'A', title: 'Drop', created_at: '', status: 'owned' } as any;
  const html = mergeComparePage(cat, fields,
    [a, [{ item_id: K, field_id: 'f1', value_text: 'Black' }] as any, { photos: 2, entries: 1, attachments: 0 }],
    [b, [{ item_id: D, field_id: 'f1', value_text: 'Black' }, { item_id: D, field_id: 'f2', value_text: '79030N' }] as any, { photos: 1, entries: 0, attachments: 3 }]);
  assert.match(html, new RegExp(`<form method="post" action="/c/A/${K}/merge"[^>]*data-confirm=`));
  assert.match(html, new RegExp(`<input type="hidden" name="with" value="${D}">`));
  assert.match(html, new RegExp(`name="keep" value="${K}" checked> Keep &lt;1&gt;`));
  assert.match(html, /2 photo\(s\), 1 journal entry, 0 attachment\(s\)/);
  assert.match(html, /<legend>Title<\/legend>/);
  assert.doesNotMatch(html, /<legend>Status<\/legend>/);
  assert.doesNotMatch(html, /<legend>Dial color<\/legend>/);
  assert.match(html, new RegExp(`name="pick:f2" value="${K}"> <span class="muted">Empty</span>`));
  assert.match(html, new RegExp(`name="pick:f2" value="${D}" checked> 79030N`));
  assert.doesNotMatch(html, /watch/i);
});

test('pick page links each candidate to the compare step', async () => {
  const { mergePickPage } = await import('../lib/views.ts');
  const item = { id: K, category_id: 'A', title: 'Keep', created_at: '' } as any;
  const html = mergePickPage(cat, item, [{ id: D, category_id: 'A', title: 'Drop <2>', created_at: '', status: 'owned' } as any], 'dr');
  assert.match(html, new RegExp(`href="/c/A/${K}/merge\\?with=${D}">Drop &lt;2&gt;</a>`));
  assert.match(html, /name="q" value="dr"/);
  assert.match(mergePickPage(cat, item, [], ''), /No other items match/);
});

test('item page offers merge to editors only', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const item = { id: K, category_id: 'A', title: 'Keep', created_at: '' } as any;
  const editor = { user_id: 'e', email: 'e', role: 'member', access: { A: 'editor' } } as any;
  const viewer = { user_id: 'v', email: 'v', role: 'member', access: { A: 'viewer' } } as any;
  assert.match(itemDetail(cat, [], item, [], [], [], [], editor), new RegExp(`href="/c/A/${K}/merge">Merge with another item</a>`));
  assert.doesNotMatch(itemDetail(cat, [], item, [], [], [], [], viewer), /\/merge"/);
});
