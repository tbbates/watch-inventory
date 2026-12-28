import assert from 'node:assert/strict';
import test from 'node:test';

const field = (id: string, label: string, field_type: string, options: string[] | null = null) =>
  ({ id, category_id: 'A', label, field_type, options, position: 0, required: false }) as any;
const fields = [
  field('f1', 'Reference', 'text'), field('f2', 'Case size', 'number'), field('f3', 'Price', 'money'),
  field('f4', 'Released', 'date'), field('f5', 'Chronometer', 'boolean'), field('f6', 'Movement', 'select', ['Automatic', 'Quartz']),
  field('f7', 'Dial', 'text'),
];

test('valuesToFill validates by type and fills only blank fields', async () => {
  const { valuesToFill } = await import('../lib/web-update.ts');
  const existing = [{ field_id: 'f7', value_text: 'Black' }];
  const out = valuesToFill(fields, existing, {
    reference: '79030N', 'Case size': '39', Price: '3900 usd', Released: '2018-03-20',
    Chronometer: 'yes', Movement: 'automatic', Dial: 'Blue', Strap: 'Leather',
  });
  assert.deepEqual(out, [
    { field_id: 'f1', value_text: '79030N' },
    { field_id: 'f2', value_number: '39' },
    { field_id: 'f3', value_number: '3900', value_currency: 'USD' },
    { field_id: 'f4', value_date: '2018-03-20' },
    { field_id: 'f5', value_bool: true },
    { field_id: 'f6', value_text: 'Automatic' },
  ]);
  const bad = valuesToFill(fields, [], { 'Case size': '39mm', Price: '3900', Released: '2018-02-30', Chronometer: 'maybe', Movement: 'Manual', Reference: ' ' });
  assert.deepEqual(bad, []);
  assert.deepEqual(valuesToFill(fields, [], { Chronometer: 'no' }), [{ field_id: 'f5', value_bool: false }]);
});

test('parseWebUpdate reads the JSON reply, even inside prose', async () => {
  const { parseWebUpdate } = await import('../lib/web-update.ts');
  const json = '{"values":{"Reference":"79030N","Case size":39},"images":["https://a.test/1.jpg"],"source_url":"https://a.test"}';
  assert.deepEqual(parseWebUpdate(`Here you go:\n${json}\nDone.`), { values: { Reference: '79030N' }, images: ['https://a.test/1.jpg'] });
  assert.deepEqual(parseWebUpdate('{"values":{}}'), { values: {}, images: [] });
  assert.equal(parseWebUpdate('no idea'), null);
  assert.equal(parseWebUpdate('{"values": "x"}'), null);
});

test('splitImages dedupes, keeps https and splits at 6', async () => {
  const { splitImages } = await import('../lib/web-update.ts');
  const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://a.test/${i}.jpg`);
  assert.deepEqual(splitImages([...urls(2), 'https://a.test/0.jpg', 'http://a.test/x.jpg', 'nope']), { direct: urls(2), pick: [] });
  assert.deepEqual(splitImages(urls(6)), { direct: urls(6), pick: [] });
  assert.deepEqual(splitImages(urls(7)), { direct: [], pick: urls(7) });
  assert.equal(splitImages(urls(30)).pick.length, 20);
});

test('webUpdatePrompt lists fields, types, options and current values', async () => {
  const { webUpdatePrompt } = await import('../lib/web-update.ts');
  const prompt = webUpdatePrompt('Watches', 'Tudor Black Bay 58', fields, [{ field_id: 'f7', value_text: 'Black' }]);
  assert.ok(prompt.includes('Tudor Black Bay 58') && prompt.includes('"Watches"'));
  assert.ok(prompt.includes('Movement') && prompt.includes('Automatic') && prompt.includes('Quartz'));
  assert.ok(prompt.includes('"Dial": "Black"'));
  assert.ok(prompt.includes('{"values"') && prompt.includes('"images"'));
});

const cat = { id: 'A', name: 'Watches', icon_path: null, icon_title: null, hide_name: false, position: 0 };
const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' } as any;
const editor = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor' } } as any;
const viewer = { user_id: 'v', email: 'v', role: 'member', access: { A: 'viewer' } } as any;

test('edit page offers Update from the web, details page does not', async () => {
  const { itemDetail, itemForm } = await import('../lib/views.ts');
  const edit = itemForm(cat, [], { item, values: [] }, '', 'Filled 2 details.');
  assert.match(edit, /<\/form>\s*<form[^>]*action="\/c\/A\/i\/web-update"/);
  assert.ok(edit.includes('Filled 2 details.'));
  assert.doesNotMatch(itemForm(cat, []), /web-update/);
  assert.doesNotMatch(itemDetail(cat, [], item, [], [], [], [], editor), /web-update/);
});

test('picker shows each image with a checkbox and no referrer', async () => {
  const { webUpdatePicker } = await import('../lib/views.ts');
  const html = webUpdatePicker(cat, item, ['https://a.test/1.jpg', 'https://a.test/"2.jpg'], 'Filled 2 details.');
  assert.match(html, /action="\/c\/A\/i\/web-update\/photos"/);
  assert.equal(html.match(/type="checkbox" name="url"/g)?.length, 2);
  assert.equal(html.match(/referrerpolicy="no-referrer"/g)?.length, 2);
  assert.ok(html.includes('&quot;2.jpg') && html.includes('Filled 2 details.'));
});

test('picked photos: viewers refused, more than 6 or private URLs refused before fetching', async () => {
  const { webUpdatePhotosPost } = await import('../lib/web-update.ts');
  const form = (urls: string[]) => { const f = new FormData(); for (const u of urls) f.append('url', u); return f; };
  await assert.rejects(webUpdatePhotosPost({} as any, viewer, 'A', 'i', form(['https://a.test/1.jpg'])), /read-only/);
  const many = Array.from({ length: 7 }, (_, i) => `https://a.test/${i}.jpg`);
  await assert.rejects(webUpdatePhotosPost({} as any, editor, 'A', 'i', form(many)), /up to 6/);
  const res = await webUpdatePhotosPost({} as any, editor, 'A', 'i', form(['https://127.0.0.1/x.jpg']));
  assert.match(res.headers.get('location')!, /^\/c\/A\/i\?message=No\+photos\+added/);
});
