import assert from 'node:assert/strict';
import test from 'node:test';

const field = (over: Record<string, unknown>) =>
  ({ id: 'f', category_id: 'c', label: 'Field', field_type: 'text', options: null, position: 0, required: false, ...over }) as any;

test('money field parses amount + uppercased currency; rejects bad input', async () => {
  const { fieldValueFromForm } = await import('../lib/model.ts');
  const money = field({ id: 'p', label: 'Purchase price', field_type: 'money' });
  const form = new FormData(); form.set('p', '1200.50'); form.set('p_currency', 'usd');
  assert.deepEqual(fieldValueFromForm(money, form), { field_id: 'p', value_number: '1200.50', value_currency: 'USD' });
  const bad = new FormData(); bad.set('p', '12'); bad.set('p_currency', 'US');
  assert.throws(() => fieldValueFromForm(money, bad));
});

test('number/date/select validate; required empty throws; optional empty is null', async () => {
  const { fieldValueFromForm } = await import('../lib/model.ts');
  assert.throws(() => fieldValueFromForm(field({ field_type: 'number', required: true }), new FormData()));
  assert.equal(fieldValueFromForm(field({ field_type: 'text' }), new FormData()), null);
  const d = new FormData(); d.set('f', '2026-13-40');
  assert.throws(() => fieldValueFromForm(field({ field_type: 'date' }), d));
  const s = new FormData(); s.set('f', 'Platinum');
  assert.throws(() => fieldValueFromForm(field({ field_type: 'select', options: ['Gold', 'Silver'] }), s));
});

test('itemFromForm requires a title and collects non-empty values', async () => {
  const { itemFromForm } = await import('../lib/model.ts');
  const fields = [field({ id: 'a', field_type: 'text' }), field({ id: 'b', field_type: 'number' })];
  assert.throws(() => itemFromForm(fields, new FormData()));
  const form = new FormData(); form.set('title', 'Gold band'); form.set('a', 'Cartier');
  assert.deepEqual(itemFromForm(fields, form), { title: 'Gold band', values: [{ field_id: 'a', value_text: 'Cartier' }] });
});

test('canView/canEdit respect owner and per-category grants', async () => {
  const { canView, canEdit } = await import('../lib/model.ts');
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: {} } as any;
  const m = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor', B: 'viewer' } } as any;
  assert.equal(canEdit(owner, 'anything'), true);
  assert.equal(canEdit(m, 'A'), true);
  assert.equal(canEdit(m, 'B'), false);
  assert.equal(canView(m, 'B'), true);
  assert.equal(canView(m, 'C'), false);
});

test('grantsFromForm keeps only editor/viewer selections', async () => {
  const { grantsFromForm } = await import('../lib/model.ts');
  const form = new FormData();
  form.set('role_A', 'editor'); form.set('role_B', 'none'); form.set('role_C', 'viewer');
  assert.deepEqual(grantsFromForm(['A', 'B', 'C'], form), [
    { category_id: 'A', role: 'editor' }, { category_id: 'C', role: 'viewer' },
  ]);
});

test('HTML output escapes journal text and user-provided attributes', async () => {
  const { escape } = await import('../lib/model.ts');
  assert.equal(escape('<a title="x&y">Bob' + "'s" + '</a>'), '&lt;a title=&quot;x&amp;y&quot;&gt;Bob&#39;s&lt;/a&gt;');
});

test('markdown renders formatting and keeps single line breaks', async () => {
  const { markdown } = await import('../lib/views.ts');
  const out = markdown('**bold** _it_\nnext line\n\n- one\n- two');
  assert.match(out, /<strong>bold<\/strong> <em>it<\/em><br>/);
  assert.match(out, /<ul>\s*<li>one<\/li>/);
});

test('markdown escapes raw HTML and drops unsafe links and images', async () => {
  const { markdown } = await import('../lib/views.ts');
  const out = markdown('<script>x</script> <b onclick="y">b</b>\n\n[bad](javascript:alert(1)) ![p](https://e.test/p.png) [ok](https://e.test)');
  assert.doesNotMatch(out, /<script|<b |<img|javascript:/);
  assert.match(out, /&lt;script&gt;/);
  assert.match(out, /bad p <a href="https:\/\/e.test">ok<\/a>/);
});

test('journal entries and blog posts render markdown', async () => {
  const { itemJournal, blogPost } = await import('../lib/views.ts');
  const item = { id: 'i', category_id: 'A', title: 'T' } as never;
  const entries = [{ id: 'e1', item_id: 'i', author_email: 'a@b.test', body: '**hi**', created_at: '2026-01-01T00:00:00Z' }] as never;
  const owner = { role: 'owner', grants: {} } as never;
  assert.match(itemJournal('A', item, entries, [], owner), /<strong>hi<\/strong>/);
  assert.match(blogPost({ ...samplePost, body: '# Title' }), /<h1>Title<\/h1>/);
});

const samplePost = {
  id: '11111111-1111-1111-1111-111111111111', slug: 'my-first-watch', title: 'My First Watch',
  body: 'Body text', published_at: '2026-01-01T00:00:00.000Z', discussion_enabled: true,
  item_id: null, image_path: null,
};

test('published post embeds utterances discussion keyed by slug, not Discord', async () => {
  const { blogPost } = await import('../lib/views.ts');
  process.env.UTTERANCES_REPO = 'tbbates/watch-inventory';
  const out = blogPost(samplePost);
  assert.match(out, /data-utterances-repo="tbbates\/watch-inventory"/);
  assert.match(out, /data-utterances-term="my-first-watch"/);
  assert.doesNotMatch(out, /discord|widgetbot/i);
});

test('discussion is omitted when disabled or when the repo is unset', async () => {
  const { blogPost } = await import('../lib/views.ts');
  process.env.UTTERANCES_REPO = 'tbbates/watch-inventory';
  assert.doesNotMatch(blogPost({ ...samplePost, discussion_enabled: false }), /discussion-embed/);
  delete process.env.UTTERANCES_REPO;
  assert.doesNotMatch(blogPost(samplePost), /discussion-embed/);
});

test('linkFromForm accepts http(s) URLs with optional label; rejects others', async () => {
  const { linkFromForm } = await import('../lib/model.ts');
  const ok = new FormData(); ok.set('url', ' https://example.com/manual '); ok.set('label', 'Manual');
  assert.deepEqual(linkFromForm(ok), { url: 'https://example.com/manual', label: 'Manual' });
  const bare = new FormData(); bare.set('url', 'http://x.io');
  assert.deepEqual(linkFromForm(bare), { url: 'http://x.io', label: null });
  for (const bad of ['', 'javascript:alert(1)', 'not a url', 'ftp://x.io']) {
    const f = new FormData(); f.set('url', bad);
    assert.throws(() => linkFromForm(f));
  }
});

test('attachmentDisposition forces download with a safe filename', async () => {
  const { attachmentDisposition } = await import('../lib/model.ts');
  assert.equal(attachmentDisposition('Rëceipt "1".pdf'),
    `attachment; filename="R_ceipt__1_.pdf"; filename*=UTF-8''R%C3%ABceipt%20%221%22.pdf`);
});

test('isImageName matches raster images only (no svg)', async () => {
  const { isImageName } = await import('../lib/model.ts');
  for (const name of ['a.jpg', 'B.JPEG', 'c.png', 'd.webp', 'e.avif', 'f.gif']) assert.equal(isImageName(name), true);
  for (const name of ['x.svg', 'y.pdf', 'jpg', null]) assert.equal(isImageName(name), false);
});

test('tableColumns: all fields by default, else only chosen, in field order', async () => {
  const { tableColumns } = await import('../lib/model.ts');
  const fields = [field({ id: 'a' }), field({ id: 'b' }), field({ id: 'c' })];
  assert.deepEqual(tableColumns(fields, new URLSearchParams()).map((f) => f.id), ['a', 'b', 'c']);
  assert.deepEqual(tableColumns(fields, new URLSearchParams('cols=&cols=c&cols=a')).map((f) => f.id), ['a', 'c']);
  assert.deepEqual(tableColumns(fields, new URLSearchParams('cols=')), []);
});

test('xlsx writes a workbook with escaped strings and numeric cells', async () => {
  const { xlsx } = await import('../lib/xlsx.ts');
  const { unzipSync, strFromU8 } = await import('fflate');
  const files = unzipSync(xlsx('Rings/Bands', [['Name', 'Size'], ['<Gold> & "Co"', 7.5], [null, '']]));
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml']) {
    assert.ok(files[part], part);
  }
  const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
  assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">&lt;Gold&gt; &amp; &quot;Co&quot;<\/t><\/is><\/c>/);
  assert.match(sheet, /<c r="B2"><v>7.5<\/v><\/c>/);
  assert.doesNotMatch(sheet, /r="A3"/);
  assert.match(strFromU8(files['xl/workbook.xml']), /name="Rings_Bands"/);
});

test('journal entries get an edit form for editors only', async () => {
  const { itemJournal } = await import('../lib/views.ts');
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  const entries = [{ id: 'e1', author_email: 'a@x', body: 'Old <text>', created_at: '2026-01-01T00:00:00Z' }];
  const editor = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor' } } as any;
  const viewer = { user_id: 'm', email: 'm', role: 'member', access: { A: 'viewer' } } as any;
  const out = itemJournal('A', item, entries, [], editor);
  assert.match(out, /action="\/c\/A\/i\/journal\/e1"/);
  assert.match(out, /<textarea name="body"[^>]*>Old &lt;text&gt;<\/textarea>/);
  assert.doesNotMatch(itemJournal('A', item, entries, [], viewer), /journal\/e1/);
});

const owner = { user_id: 'o', email: 'o', role: 'owner', access: {} } as any;
const member = { user_id: 'm', email: 'm', role: 'member', access: { A: 'viewer' } } as any;

test('page shell has a hamburger that controls the sidebar nav', async () => {
  const { page } = await import('../lib/views.ts');
  const out = page('T', '<p>x</p>', owner);
  assert.match(out, /<button[^>]*class="sidebar-toggle"[^>]*aria-controls="sidebar"[^>]*aria-expanded="true"/);
  assert.match(out, /<aside id="sidebar" class="sidebar">[\s\S]*href="\/categories"[\s\S]*Sign out[\s\S]*<\/aside>/);
  assert.doesNotMatch(page('T', '', member), /href="\/categories"/);
  assert.match(page('T', '', null), /<aside id="sidebar"[\s\S]*href="\/sign-in"/);
});

test('collapsed state is restored from localStorage before first paint', async () => {
  const { page } = await import('../lib/views.ts');
  const head = page('T', '', owner).split('</head>')[0];
  assert.match(head, /localStorage\.getItem\('sidebar'\)\s*===\s*'collapsed'/);
  assert.match(head, /classList\.add\('sidebar-collapsed'\)/);
});

test('collection defaults to gallery view; table only when asked', async () => {
  const { itemList } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'Watches', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const items = [{ id: 'i', category_id: 'A', title: 'T', created_at: '' }];
  const list = (q: string) => itemList(member, cat, [], items, [], [], new URLSearchParams(q), 1, 1, 24);
  assert.match(list(''), /class="gallery"/);
  assert.doesNotMatch(list(''), /<table/);
  assert.match(list('view=table'), /<table/);
});

test('mfaState: owner must enrol; anyone with an authenticator must use it', async () => {
  const { mfaState } = await import('../lib/model.ts');
  assert.equal(mfaState('owner', false, 'aal1'), 'enroll');
  assert.equal(mfaState('member', false, 'aal1'), 'ok');
  assert.equal(mfaState(undefined, false, null), 'ok');
  for (const role of ['owner', 'member'] as const) {
    assert.equal(mfaState(role, true, 'aal1'), 'challenge');
    assert.equal(mfaState(role, true, null), 'challenge');
    assert.equal(mfaState(role, true, 'aal2'), 'ok');
  }
});

test('two-factor pages escape values and keep the password return', async () => {
  const { mfaEnroll, mfaChallenge, mfaSettings } = await import('../lib/views.ts');
  const enroll = mfaEnroll('f"1', 'data:image/svg+xml;utf-8,%3Csvg%3E', 'ABC<2', true, '');
  assert.match(enroll, /value="f&quot;1"/);
  assert.match(enroll, /ABC&lt;2/);
  assert.match(enroll, /action="\/auth\/sign-out"/);
  const factors = [{ id: 'a', friendly_name: '<b>Phone</b>', created_at: '2026-01-01T00:00:00Z' }];
  assert.match(mfaChallenge(factors, '', true), /name="then" value="password"/);
  assert.doesNotMatch(mfaChallenge(factors, ''), /name="then"/);
  assert.match(mfaSettings(owner, factors, ''), /&lt;b&gt;Phone&lt;\/b&gt;[\s\S]*always needs at least one/);
});

test('tags: chips escape, editors get add/remove, the list filters by tag', async () => {
  const { itemDetail, itemList, tagPage } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'Watches', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  const tags = [{ id: 't1', name: '<b>Gift</b>' }];
  const editor = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor' } } as any;
  const edit = itemDetail(cat, [], item, [], [], [], [], editor, '', tags, tags);
  assert.match(edit, /&lt;b&gt;Gift&lt;\/b&gt;/);
  assert.match(edit, /action="\/c\/A\/i\/tags\/t1\/remove"/);
  assert.match(edit, /action="\/c\/A\/i\/tags"[\s\S]*<datalist id="tag-names"><option value="&lt;b&gt;Gift&lt;\/b&gt;">/);
  const view = itemDetail(cat, [], item, [], [], [], [], member, '', tags, []);
  assert.match(view, /href="\/tags\/t1"/);
  assert.doesNotMatch(view, /tags\/t1\/remove|name="tags"/);

  const list = itemList(member, cat, [], [item], [], [], new URLSearchParams('tag=t1&view=table'), 1, 1, 24, [], new Map([['i', tags]]), tags);
  assert.match(list, /<select name="tag"><option value="">Any<\/option><option value="t1" selected>/);
  assert.match(list, /href="\/c\/A\/export\?tag=t1"/);
  assert.match(list, /<td><a href="\/c\/A\/i">T<\/a><ul class="tags">/);

  const items = [{ id: 'i', title: 'T', category_id: 'A', category: 'Watches' }];
  assert.match(tagPage(owner, tags[0], items, [{ id: 't2', name: 'Other' }], ''), /tags\/t1\/rename[\s\S]*tags\/t1\/merge[\s\S]*tags\/t1\/delete/);
  assert.doesNotMatch(tagPage(member, tags[0], items, [], ''), /rename|merge|delete/);
});

test('search page: groups by kind, links each hit, keeps only <mark> from snippets', async () => {
  const { searchPage, page } = await import('../lib/views.ts');
  const hit = { item_id: 'i', entry_id: null, tag_id: null, category_id: 'A', category_name: 'Watches', title: 'T&T', rank: 1 };
  const html = searchPage('a"b', [
    { ...hit, kind: 'item', snippet: '<mark>311.30</mark><img src=x onerror=alert(1)>' },
    { ...hit, kind: 'journal', entry_id: 'e1', snippet: 'serviced' },
    { ...hit, kind: 'tag', tag_id: 't1', snippet: '<mark>moon</mark>' },
  ]);
  assert.match(html, /value="a&quot;b"/);
  assert.match(html, /<h2>Items<\/h2>[\s\S]*<h2>Journal<\/h2>[\s\S]*<h2>Tags<\/h2>/);
  assert.match(html, /href="\/c\/A\/i">T&amp;T<\/a>/);
  assert.match(html, /href="\/c\/A\/i#entry-e1"/);
  assert.match(html, /href="\/tags\/t1"/);
  assert.match(html, /<mark>311.30<\/mark>&lt;img/);
  assert.doesNotMatch(html, /<img/);
  assert.match(searchPage('zz', []), /No matches for “zz”|No matches/);
  assert.match(page('x', '', member), /<form class="site-search" action="\/search" role="search">/);
  assert.doesNotMatch(page('x', ''), /site-search/);
});

test('safeNext keeps same-origin paths only', async () => {
  const { safeNext } = await import('../lib/model.ts');
  assert.equal(safeNext('/oauth/consent?authorization_id=a-1'), '/oauth/consent?authorization_id=a-1');
  for (const bad of ['//evil.test', '/\\evil.test', 'https://evil.test', 'javascript:alert(1)', '/a b', '/x\\y', '', null, 3, '/' + 'a'.repeat(2001)]) {
    assert.equal(safeNext(bad), '', String(bad));
  }
});

test('sign-in and two-factor forms carry next', async () => {
  const { authPage, mfaChallenge, mfaEnroll } = await import('../lib/views.ts');
  const next = '/oauth/consent?authorization_id=a&x="';
  const hidden = /<input type="hidden" name="next" value="\/oauth\/consent\?authorization_id=a&amp;x=&quot;">/;
  assert.match(authPage('/sign-in', '', '', next), hidden);
  assert.doesNotMatch(authPage('/sign-in', '', ''), /name="next"/);
  assert.match(mfaChallenge([{ id: 'f', created_at: '' }], '', false, next), hidden);
  assert.match(mfaEnroll('f', 'data:', 'S', true, '', next), hidden);
});

test('canConnect: owner or an editor somewhere', async () => {
  const { canConnect } = await import('../lib/model.ts');
  assert.equal(canConnect(owner), true);
  assert.equal(canConnect({ ...member, access: { A: 'viewer', B: 'editor' } }), true);
  assert.equal(canConnect(member), false);
});

test('consent page names the client, escapes it, and posts both choices', async () => {
  const { consentPage } = await import('../lib/views.ts');
  const html = consentPage('auth-1"', { name: '<b>Claude</b>', uri: 'javascript:alert(1)' }, owner);
  assert.match(html, /&lt;b&gt;Claude&lt;\/b&gt;/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<form method="post" action="\/oauth\/consent"[\s\S]*name="authorization_id" value="auth-1&quot;"/);
  assert.match(html, /name="decision" value="approve"[\s\S]*name="decision" value="deny"/);
  assert.match(html, /can.t delete/i);
});

const reportFields = [
  ['f1', 'Serial number', 'text'], ['f2', 'Manufacturer', 'text'], ['f3', 'Dial color', 'text'],
  ['f4', 'Purchase price', 'money'], ['f5', 'Purchase date', 'date'], ['f6', 'Model', 'text'],
].map(([id, label, field_type], position) => ({ id, category_id: 'A', label, field_type, options: null, position, required: false })) as any[];

test('reportDetails: insurer fields first in a fixed order, then the rest, value not recorded', async () => {
  const { reportDetails } = await import('../lib/model.ts');
  const values = [
    { field_id: 'f1', value_text: 'SN<1>' }, { field_id: 'f2', value_text: 'Omega' }, { field_id: 'f3', value_text: 'Black' },
    { field_id: 'f4', value_number: '5200', value_currency: 'USD' }, { field_id: 'f5', value_date: '2024-03-01' },
  ];
  const { key, other } = reportDetails(reportFields, values);
  assert.deepEqual(key.map(([k]) => k), ['Manufacturer', 'Model', 'Serial number', 'Purchase date', 'Purchase price', 'Current value']);
  assert.equal(key.find(([k]) => k === 'Model')![1], '');
  assert.equal(key.find(([k]) => k === 'Current value')![1], 'Not recorded');
  assert.match(key.find(([k]) => k === 'Purchase price')![1], /USD\s5,200\.00/);
  assert.deepEqual(other, [['Dial color', 'Black']]);
});

test('purchaseTotals sums purchase prices per currency', async () => {
  const { purchaseTotals } = await import('../lib/model.ts');
  const fields = reportFields;
  const values = [
    { field_id: 'f4', value_number: '100.50', value_currency: 'USD' }, { field_id: 'f4', value_number: '200', value_currency: null },
    { field_id: 'f4', value_number: '50', value_currency: 'EUR' }, { field_id: 'f1', value_number: '999' },
  ];
  assert.deepEqual(purchaseTotals(fields, values), [['EUR', 50], ['USD', 300.5]]);
});

test('report page: cover, one section per item, escaped, photos and receipts, print button', async () => {
  const { reportPage } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'Watches<>', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const html = reportPage({
    title: 'Insurance report', generated: '2026-12-27', email: 'o@example.test',
    totals: [['USD', 5200]],
    items: [{
      item: { id: 'i', category_id: 'A', title: 'Speedy <b>', created_at: '' }, category: cat,
      details: { key: [['Manufacturer', 'Omega'], ['Current value', 'Not recorded']], other: [['Dial color', 'Black']] },
      photos: [{ id: 'p1', item_id: 'i', path: 'x', filename: 'a.jpg', is_cover: true, created_at: '' }],
      documents: [
        { id: 'd1', category_id: null, item_id: 'i', entry_id: null, path: 'i/x/y', filename: 'receipt.jpg', url: null, label: null, is_cover: false, created_at: '' },
        { id: 'd2', category_id: null, item_id: 'i', entry_id: null, path: 'i/x/z', filename: 'warranty.pdf', url: null, label: null, is_cover: false, created_at: '' },
        { id: 'd3', category_id: null, item_id: 'i', entry_id: null, path: null, filename: null, url: 'https://shop.test/r', label: 'Order', is_cover: false, created_at: '' },
      ],
    }],
  }, owner);
  assert.match(html, /<button type="button" class="button" data-print>Print \/ Save as PDF<\/button>/);
  assert.match(html, /1 item[\s\S]*USD\s5,200\.00/);
  assert.match(html, /<section class="report-item"><h2>Speedy &lt;b&gt;<\/h2><p class="muted">Watches&lt;&gt;<\/p>/);
  assert.match(html, /<img src="\/media\/item\/p1"/);
  assert.match(html, /<img src="\/files\/d1\?view" alt="receipt.jpg"/);
  assert.match(html, /warranty\.pdf/);
  assert.match(html, /href="https:\/\/shop.test\/r"[^>]*>Order</);
  assert.match(html, /<dt>Current value<\/dt><dd>Not recorded<\/dd>/);
  assert.match(reportPage({ title: 'T', generated: 'd', email: 'e', totals: [], items: [] }, owner), /No items to report/);
});

test('report links on collection, category and item pages', async () => {
  const { categoryGrid, itemList, itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  assert.match(categoryGrid(member, [cat]), /href="\/report"/);
  assert.match(itemList(member, cat, [], [item], [], [], new URLSearchParams(), 1, 1, 24), /href="\/c\/A\/report"/);
  assert.match(itemDetail(cat, [], item, [], [], [], [], member), /href="\/c\/A\/i\/report"/);
});
