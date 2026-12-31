import assert from 'node:assert/strict';
import test from 'node:test';
// Test owner of every category.
const allOwned = new Proxy({}, { get: () => 'owner' }) as any;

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
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: allOwned } as any;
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

test('auditor sees money; viewer sees the item but not money', async () => {
  const { canView, canEdit, canSeeMoney } = await import('../lib/model.ts');
  const m = { user_id: 'm', email: 'm', role: 'member', access: { A: 'auditor', B: 'viewer', E: 'editor' } } as any;
  assert.deepEqual(['A', 'B', 'E', 'C'].map((c) => [canView(m, c), canEdit(m, c), canSeeMoney(m, c)]),
    [[true, false, true], [true, false, false], [true, true, true], [false, false, false]]);
  assert.equal(canSeeMoney({ ...m, access: { X: 'owner' } }, 'X'), true);
});

test('visibleFields drops money fields for viewers only', async () => {
  const { visibleFields } = await import('../lib/model.ts');
  const fields = [{ id: 't', field_type: 'text' }, { id: 'p', field_type: 'money' }] as any;
  const as = (role: string) => visibleFields({ user_id: 'm', email: 'm', role: 'member', access: { A: role } } as any, 'A', fields).map((f) => f.id);
  assert.deepEqual([as('viewer'), as('auditor')], [['t'], ['t', 'p']]);
});

test('owning a category is per category; the site Owner role gives no access', async () => {
  const { canView, canEdit, canSeeMoney, canConnect } = await import('../lib/model.ts');
  const m = { user_id: 'm', email: 'm', role: 'member', access: { A: 'owner' } } as any;
  assert.deepEqual([canView(m, 'A'), canEdit(m, 'A'), canSeeMoney(m, 'A')], [true, true, true]);
  const site = { user_id: 'o', email: 'o', role: 'owner', access: { B: 'viewer' } } as any;
  assert.deepEqual([canView(site, 'A'), canEdit(site, 'B'), canSeeMoney(site, 'B')], [false, false, false]);
  assert.equal(canConnect({ ...m, access: {} }), true, 'anyone can connect their own collection');
});

test('grantsFromForm keeps auditor selections', async () => {
  const { grantsFromForm } = await import('../lib/model.ts');
  const form = new FormData(); form.set('role_A', 'auditor');
  assert.deepEqual(grantsFromForm(['A'], form), [{ category_id: 'A', role: 'auditor' }]);
});

test('sharing offers Auditor, Viewer and Editor', async () => {
  const { sharing } = await import('../lib/views.ts');
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: allOwned } as any;
  const html = sharing(owner, [{ user_id: 'u', email: 'x@y.test', grants: { A: 'auditor' } }], [], [{ id: 'A', name: 'Alpha' } as any], '', '');
  assert.match(html, /<option value="auditor" selected>Auditor<\/option>/);
  assert.match(html, /<option value="viewer">Viewer<\/option>/);
});

test('item page hides the value section from viewers', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'Alpha' } as any;
  const item = { id: 'i', category_id: 'A', title: 'Sub', status: 'owned' } as any;
  const as = (role: string) => itemDetail(cat, [], item, [], [], [], [], { user_id: 'm', email: 'm', role: 'member', access: { A: role } } as any);
  assert.match(as('auditor'), /id="value"/);
  assert.doesNotMatch(as('viewer'), /id="value"/);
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
  const owner = { role: 'owner', access: allOwned } as never;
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

test('tableColumns: all fields by default, else the saved order without hidden ones; new fields go last', async () => {
  const { columnsFromForm, tableColumns } = await import('../lib/model.ts');
  const fields = [field({ id: 'a' }), field({ id: 'b' }), field({ id: 'c' })];
  const ids = (choice: any) => tableColumns(fields, choice).map((f) => f.id);
  assert.deepEqual(ids(null), ['a', 'b', 'c']);
  assert.deepEqual(ids({ field_order: ['c', 'gone', 'a'], hidden: ['a'] }), ['c', 'b']);
  const form = new FormData();
  for (const id of ['c', 'x', 'a', 'b', 'c']) form.append('order', id);
  for (const id of ['b', 'c', 'x']) form.append('cols', id);
  const choice = columnsFromForm(fields, form);
  assert.deepEqual(choice, { field_order: ['c', 'a', 'b'], hidden: ['a'] });
  assert.deepEqual(ids(choice), ['c', 'b']);
});

test('table view shows saved columns in order; the picker keeps hidden ones in place', async () => {
  const { itemList } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const fields = [field({ id: 'a', label: 'Aa' }), field({ id: 'b', label: 'Bb' }), field({ id: 'c', label: 'Cc' })];
  const html = itemList(member, cat, fields, [{ id: 'i', category_id: 'A', title: 'T', created_at: '' }], [], [],
    new URLSearchParams('view=table&q=T'), 1, 1, 24, [], undefined, [], undefined, undefined, { field_order: ['c', 'b', 'a'], hidden: ['b'] });
  const order = (tag: string) => [...html.matchAll(new RegExp(`<${tag} data-column="(\\w)"`, 'g'))].map((m) => m[1]);
  assert.deepEqual(order('th'), ['c', 'a']);
  assert.deepEqual(order('li'), ['c', 'b', 'a']);
  assert.match(html, /<form method="post" action="\/c\/A\/columns"[\s\S]*name="q" value="T"/);
  assert.match(html, /value="a" checked/);
  assert.doesNotMatch(html, /value="b" checked/);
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

const owner = { user_id: 'o', email: 'o', role: 'owner', access: allOwned } as any;
const member = { user_id: 'm', email: 'm', role: 'member', access: { A: 'auditor' } } as any;

test('page shell has a hamburger that controls the sidebar nav', async () => {
  const { page } = await import('../lib/views.ts');
  const out = page('T', '<p>x</p>', owner);
  assert.match(out, /<button[^>]*class="sidebar-toggle"[^>]*aria-controls="sidebar"[^>]*aria-expanded="true"/);
  assert.match(out, /<aside id="sidebar" class="sidebar">[\s\S]*href="\/categories"[\s\S]*Sign out[\s\S]*<\/aside>/);
  assert.match(page('T', '', member), /href="\/categories"/, 'everyone has a collection');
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
  const tags = [{ id: 't1', name: '<b>Gift</b>', owner_id: 'o' }];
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

test('parts: setup lists parts, parts link back, editors add and remove', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'Setups', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'Sage 5wt', created_at: '' };
  const rod = { id: 'r', title: '<b>Sage X</b>', category_id: 'R', category: 'Rods' };
  const reel = { id: 'l', title: 'Hatch 5', category_id: 'L', category: 'Reels' };
  const editor = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor' } } as any;
  const edit = itemDetail(cat, [], item, [], [], [], [], editor, '', [], [], [], [], [], [], '',
    { parts: [rod], usedIn: [], choices: [rod, reel] });
  assert.match(edit, /<h2>Parts<\/h2>[\s\S]*href="\/c\/R\/r">&lt;b&gt;Sage X&lt;\/b&gt;/);
  assert.match(edit, /action="\/c\/A\/i\/parts\/r\/remove"/);
  assert.match(edit, /action="\/c\/A\/i\/parts"[\s\S]*<optgroup label="Reels"><option value="l">Hatch 5/);
  assert.doesNotMatch(edit, /<option value="r">/);

  const view = itemDetail(cat, [], item, [], [], [], [], member, '', [], [], [], [], [], [], '',
    { parts: [], usedIn: [{ ...rod, title: 'Setup A' }], choices: [] });
  assert.match(view, /<h2>Used in<\/h2>[\s\S]*href="\/c\/R\/r">Setup A/);
  assert.doesNotMatch(view, /<h2>Parts<\/h2>|\/parts/);
});

test('partLinks drops hidden items and sorts by category, then title', async () => {
  const { partLinks } = await import('../lib/parts.ts');
  const row = (id: string, title: string, name: string) => ({ id, title, category_id: 'c', categories: { name } });
  assert.deepEqual(partLinks([row('b', 'Zed', 'Reels'), null, row('c', 'Sage', 'Rods'), row('a', 'Abel', 'Reels')]).map((p) => p.id),
    ['a', 'b', 'c']);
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

test('canConnect: anyone can connect', async () => {
  const { canConnect } = await import('../lib/model.ts');
  assert.equal(canConnect(owner), true);
  assert.equal(canConnect({ ...member, access: { A: 'viewer', B: 'editor' } }), true);
  assert.equal(canConnect(member), true);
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

test('report links on category and item pages', async () => {
  const { itemList, itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  assert.match(itemList(member, cat, [], [item], [], [], new URLSearchParams(), 1, 1, 24), /href="\/c\/A\/report"/);
  assert.match(itemDetail(cat, [], item, [], [], [], [], member), /href="\/c\/A\/i\/report"/);
});

const price = (amount: number, currency = 'USD') => ({ amount, currency });

test('purchasePrices reads the Purchase price money field per item', async () => {
  const { purchasePrices } = await import('../lib/model.ts');
  const values = [
    { item_id: 'a', field_id: 'f4', value_number: '100.50', value_currency: 'EUR' },
    { item_id: 'b', field_id: 'f4', value_number: '200', value_currency: null },
    { item_id: 'c', field_id: 'f1', value_number: '999' }, { item_id: 'd', field_id: 'f4', value_number: null },
  ];
  assert.deepEqual([...purchasePrices(reportFields, values)], [['a', price(100.5, 'EUR')], ['b', price(200)]]);
});

test('valueTotals: current value, else purchase price; gain only in matching currency', async () => {
  const { valueTotals } = await import('../lib/model.ts');
  const paid = new Map([['a', price(1000)], ['b', price(500)], ['c', price(800, 'EUR')], ['d', price(0.1)]]);
  const now = new Map([['a', price(1500.25)], ['c', price(900)], ['d', price(0.2)], ['e', price(300, 'CHF')]]);
  // a: valued, gain 500.25. b: counted at cost. c: USD value vs EUR price, no gain.
  // d: float sums stay in cents. e: valued, no price. f: nothing recorded.
  assert.deepEqual(valueTotals(['a', 'b', 'c', 'd', 'e', 'f'], paid, now), {
    rows: [
      { currency: 'CHF', value: 300, gain: null },
      { currency: 'USD', value: 2900.45, gain: 500.35 },
    ],
    valued: 4, atCost: 1, missing: 1,
  });
  assert.deepEqual(valueTotals(['b'], paid, now).rows, [{ currency: 'USD', value: 500, gain: null }]);
  assert.deepEqual(valueTotals([], paid, now), { rows: [], valued: 0, atCost: 0, missing: 0 });
});

test('valuationFromForm validates amount, currency, date, source and note', async () => {
  const { valuationFromForm } = await import('../lib/model.ts');
  const form = (over: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ amount: '4200.5', currency: 'chf', as_of: '2026-12-01', source: 'appraisal', note: ' Insured ', ...over })) f.set(k, v);
    return f;
  };
  assert.deepEqual(valuationFromForm(form({}), '2026-12-27'),
    { amount: '4200.5', currency: 'CHF', as_of: '2026-12-01', source: 'appraisal', note: 'Insured' });
  assert.equal(valuationFromForm(form({ note: '' }), '2026-12-27').note, null);
  const bad: Record<string, string>[] = [{ amount: '' }, { amount: '-1' }, { amount: '1.234' }, { currency: 'US' }, { as_of: '2026-02-30' },
    { as_of: '2026-12-28' }, { source: 'guess' }];
  for (const over of bad) {
    assert.throws(() => valuationFromForm(form(over), '2026-12-27'), JSON.stringify(over));
  }
});

test('reportDetails shows the current valuation over a Current value field', async () => {
  const { reportDetails } = await import('../lib/model.ts');
  const current = { id: 'v', item_id: 'i', amount: '6000', currency: 'USD', as_of: '2026-06-01', source: 'appraisal', note: null, created_at: '' } as const;
  const { key } = reportDetails(reportFields, [], current);
  assert.match(key.find(([k]) => k === 'Current value')![1], /^USD\s6,000\.00 \(Appraisal, Jun 1, 2026\)$/);
});

const valuation = (id: string, amount: string, as_of: string, over = {}) =>
  ({ id, item_id: 'i', amount, currency: 'USD', as_of, source: 'market', note: null, created_at: '', ...over }) as any;

test('item Value section: current value, gain, history; editors add and delete', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  const values = [{ item_id: 'i', field_id: 'f4', value_number: '1000', value_currency: 'USD' }];
  const history = [valuation('v2', '1250', '2026-06-01', { source: 'appraisal', note: '<i>Bucherer</i>' }), valuation('v1', '900', '2026-01-01')];
  const editor = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor' } } as any;
  const edit = itemDetail(cat, reportFields, item, values, [], [], [], editor, '', [], [], history);
  assert.match(edit, /<section class="section" id="value"><h2>Value<\/h2>/);
  assert.match(edit, /Current value[\s\S]*USD\s1,250\.00[\s\S]*Jun 1, 2026[\s\S]*Appraisal/);
  assert.match(edit, /\+USD\s250\.00 since purchase/);
  assert.match(edit, /&lt;i&gt;Bucherer&lt;\/i&gt;/);
  assert.match(edit, /Market check/);
  assert.match(edit, /action="\/c\/A\/i\/valuations\/v1\/delete"/);
  assert.match(edit, /<form method="post" action="\/c\/A\/i\/valuations"/);
  const view = itemDetail(cat, reportFields, item, values, [], [], [], member, '', [], [], history);
  assert.match(view, /USD\s1,250\.00/);
  assert.doesNotMatch(view, /valuations\/v1\/delete|action="\/c\/A\/i\/valuations"/);
  assert.match(itemDetail(cat, [], item, [], [], [], [], member), /No value recorded/);
});

const summary = { rows: [{ currency: 'USD', value: 2500, gain: -100 }, { currency: 'EUR', value: 50, gain: null }], valued: 2, atCost: 1, missing: 1 };

test('category list shows its value totals with notes on what was counted', async () => {
  const { itemList } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  const html = itemList(member, cat, [], [item], [], [], new URLSearchParams(), 1, 1, 24, [], new Map(), [], summary);
  assert.match(html, /<details class="value-summary"><summary>Value<\/summary>[\s\S]*USD\s2,500\.00[\s\S]*-USD\s100\.00[\s\S]*EUR\s50\.00/);
  assert.match(html, /1 item counted at purchase price/);
  assert.match(html, /1 item has no value or purchase price/);
  assert.doesNotMatch(itemList(member, cat, [], [item], [], [], new URLSearchParams(), 1, 1, 24), /value-summary/);
});

test('collection home: totals per category and overall', async () => {
  const { categoryGrid } = await import('../lib/views.ts');
  const cats = [{ id: 'A', name: 'Watches<>', icon_path: null, icon_title: null, hide_name: false, position: 0 },
    { id: 'B', name: 'Empty', icon_path: null, icon_title: null, hide_name: false, position: 1 }];
  const html = categoryGrid(member, cats, { byCategory: new Map([['A', summary]]), overall: summary });
  assert.match(html, /<details class="section value-section"><summary>[\s\S]*<table class="value-table">[\s\S]*Watches&lt;&gt;[\s\S]*USD\s2,500\.00[\s\S]*Overall/);
  assert.doesNotMatch(html, /<td>Empty<\/td>/);
  assert.doesNotMatch(categoryGrid(member, cats), /value-table/);
  assert.doesNotMatch(categoryGrid(member, cats, { byCategory: new Map(), overall: { rows: [], valued: 0, atCost: 0, missing: 0 } }), /value-table/);
});

test('report cover shows current value totals', async () => {
  const { reportPage } = await import('../lib/views.ts');
  const html = reportPage({ title: 'T', generated: 'd', email: 'e', totals: [], items: [], values: summary }, owner);
  assert.match(html, /<dt>Current value \(USD\)<\/dt><dd>USD\s2,500\.00<\/dd>/);
  assert.match(html, /1 item counted at purchase price/);
});

test('serviceFromForm: date, shop, cost with currency, work, accuracy', async () => {
  const { serviceFromForm } = await import('../lib/model.ts');
  const form = (over: Record<string, string>) => {
    const f = new FormData();
    const base = { serviced_on: '2026-12-01', serviced_by: ' Rolex Dallas ', cost: '450', currency: 'usd', work_done: ' Overhaul ', accuracy_spd: '+2.5' };
    for (const [k, v] of Object.entries({ ...base, ...over })) f.set(k, v);
    return f;
  };
  assert.deepEqual(serviceFromForm(form({}), '2026-12-27'), {
    serviced_on: '2026-12-01', serviced_by: 'Rolex Dallas', cost: '450', currency: 'USD', work_done: 'Overhaul', accuracy_spd: '2.5',
  });
  assert.deepEqual(serviceFromForm(form({ serviced_by: '', cost: '', accuracy_spd: '-1' }), '2026-12-27'),
    { serviced_on: '2026-12-01', serviced_by: null, cost: null, currency: null, work_done: 'Overhaul', accuracy_spd: '-1' });
  const bad: Record<string, string>[] = [{ serviced_on: '2026-12-28' }, { serviced_on: 'x' }, { work_done: '' }, { cost: '-5' },
    { currency: 'US' }, { accuracy_spd: '1.25' }, { accuracy_spd: 'fast' }];
  for (const over of bad) assert.throws(() => serviceFromForm(form(over), '2026-12-27'), JSON.stringify(over));
});

test('serviceDatesFromForm: optional valid dates', async () => {
  const { serviceDatesFromForm } = await import('../lib/model.ts');
  const f = new FormData(); f.set('next_service_due', '2030-01-01'); f.set('warranty_ends', '');
  assert.deepEqual(serviceDatesFromForm(f), { next_service_due: '2030-01-01', warranty_ends: null });
  const bad = new FormData(); bad.set('warranty_ends', '2030-02-30');
  assert.throws(() => serviceDatesFromForm(bad));
});

test('dueSoon: overdue service stays, warranty window is 30 back to 60 ahead', async () => {
  const { dueSoon } = await import('../lib/model.ts');
  const item = (id: string, next_service_due: string | null, warranty_ends: string | null) =>
    ({ id, category_id: 'A', title: id, created_at: '', next_service_due, warranty_ends });
  const rows = dueSoon([item('old', '2025-01-01', '2026-11-01'), item('soon', '2027-02-20', '2026-12-01'),
    item('far', '2027-03-01', '2027-03-01')], '2026-12-27');
  assert.deepEqual(rows.map((r) => `${r.item.id}:${r.kind}:${r.due_on}:${r.overdue}`),
    ['old:service:2025-01-01:true', 'soon:warranty:2026-12-01:true', 'soon:service:2027-02-20:false']);
});

const editorA = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor' } } as any;

test('item Service section: dates, records, editor forms only', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '', next_service_due: '2030-01-01', warranty_ends: null };
  const records = [{ id: 's1', item_id: 'i', serviced_on: '2026-03-01', serviced_by: '<b>Shop</b>', cost: '450', currency: 'USD',
    work_done: 'Full **service**', accuracy_spd: '2.5', created_at: '' }];
  const edit = itemDetail(cat, [], item, [], [], [], [], editorA, '', [], [], [], records);
  assert.match(edit, /<section class="section" id="service"><h2>Service<\/h2>/);
  assert.match(edit, /Next service due[\s\S]*Jan 1, 2030/);
  assert.match(edit, /Warranty ends[\s\S]*Not set/);
  assert.match(edit, /&lt;b&gt;Shop&lt;\/b&gt;/);
  assert.match(edit, /USD\s450\.00/);
  assert.match(edit, /\+2\.5 s\/day/);
  assert.match(edit, /action="\/c\/A\/i\/service\/dates"/);
  assert.match(edit, /action="\/c\/A\/i\/service\/s1"/);
  assert.match(edit, /action="\/c\/A\/i\/service\/s1\/delete"/);
  assert.match(edit, /<form method="post" action="\/c\/A\/i\/service" class="stack">/);
  const view = itemDetail(cat, [], item, [], [], [], [], member, '', [], [], [], records);
  assert.match(view, /Full \*\*service\*\*|Full <strong>service<\/strong>/);
  assert.doesNotMatch(view, /action="\/c\/A\/i\/service/);
});

test('collection home lists service and warranty dates due soon', async () => {
  const { categoryGrid } = await import('../lib/views.ts');
  const cats = [{ id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 }];
  const item = { id: 'i', category_id: 'A', title: 'Sub <1>', created_at: '' };
  const html = categoryGrid(member, cats, undefined, [{ item, kind: 'service', due_on: '2026-12-01', overdue: true }]);
  assert.match(html, /<h2>Due soon<\/h2>[\s\S]*href="\/c\/A\/i#service">Sub &lt;1&gt;<\/a>[\s\S]*Service overdue since Dec 1, 2026/);
  assert.doesNotMatch(categoryGrid(member, cats), /Due soon/);
});

test('sidebar groups tags, sharing, two-factor and sign out under Settings', async () => {
  const { page } = await import('../lib/views.ts');
  const nav = (m: unknown) => page('T', '', m as never).match(/<nav aria-label="Main navigation">([\s\S]*?)<\/nav>/)![1];
  const [main, settings] = nav(owner).split('<details class="settings">');
  assert.match(main, /href="\/">Collection[\s\S]*href="\/blog"[\s\S]*href="\/categories"/);
  assert.doesNotMatch(main, /\/rotation|\/tags|\/sharing|\/mfa|sign-out/);
  assert.match(settings, /<summary>Settings<\/summary>[\s\S]*href="\/rotation">Rotation[\s\S]*href="\/tags"[\s\S]*href="\/sharing"[\s\S]*href="\/mfa"[\s\S]*action="\/auth\/sign-out"/);
  assert.match(nav(member), /href="\/categories"[\s\S]*<details class="settings">[\s\S]*href="\/tags"[\s\S]*href="\/sharing"[\s\S]*href="\/mfa"/);
  assert.match(nav(owner), /href="\/accounts">Accounts/);
  assert.doesNotMatch(nav(member), /\/accounts|Shared with me/);
  const shared = nav({ ...member, sharers: [{ user_id: 'u1', email: 'ann@x.test' }, { user_id: 'u2', email: '<b>' }] });
  assert.match(shared, /<details class="shared"><summary>Shared with me<\/summary><a href="\/shared\/u1">ann@x.test<\/a><a href="\/shared\/u2">&lt;b&gt;<\/a><\/details>/);
  assert.doesNotMatch(nav(null), /Settings/);
});

test('Settings opens on its own pages only', async () => {
  const { page, mfaSettings } = await import('../lib/views.ts');
  assert.match(page('T', '', owner), /<details class="settings">/);
  assert.match(page('Tags', '', owner, true), /<details class="settings" open>/);
  assert.match(mfaSettings(owner, [], ''), /<details class="settings" open>/);
});

test('statusFromForm: status, provenance, date and checklist', async () => {
  const { statusFromForm } = await import('../lib/model.ts');
  const f = new FormData();
  f.set('status', 'sold'); f.set('acquired_from', ' Dealer '); f.set('departed_to', 'Buyer'); f.set('departed_on', '2026-12-01');
  for (const k of ['papers', 'box', 'papers', 'bogus']) f.append('included', k);
  assert.deepEqual(statusFromForm(f), { status: 'sold', acquired_from: 'Dealer', departed_to: 'Buyer', departed_on: '2026-12-01', included: ['box', 'papers'] });
  const empty = new FormData(); empty.set('status', 'owned');
  assert.deepEqual(statusFromForm(empty), { status: 'owned', acquired_from: null, departed_to: null, departed_on: null, included: [] });
  const bad = new FormData(); bad.set('status', 'lost');
  assert.throws(() => statusFromForm(bad));
  const badDate = new FormData(); badDate.set('status', 'sold'); badDate.set('departed_on', '2026-02-30');
  assert.throws(() => statusFromForm(badDate));
});

test('show filter: collection holds owned, in service and loaned', async () => {
  const { showStatuses, heldStatuses } = await import('../lib/model.ts');
  assert.deepEqual(heldStatuses, ['owned', 'in_service', 'loaned']);
  assert.deepEqual(showStatuses(new URLSearchParams()), heldStatuses);
  assert.deepEqual(showStatuses(new URLSearchParams('show=bogus')), heldStatuses);
  assert.deepEqual(showStatuses(new URLSearchParams('show=wishlist')), ['wishlist']);
  assert.deepEqual(showStatuses(new URLSearchParams('show=gone')), ['sold', 'gifted']);
  assert.equal(showStatuses(new URLSearchParams('show=all')), null);
});

test('category list: Show filter carried to export, badges for non-owned items', async () => {
  const { itemList } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const items = [{ id: 'i', category_id: 'A', title: 'T', created_at: '', status: 'in_service' },
    { id: 'j', category_id: 'A', title: 'U', created_at: '', status: 'owned' }] as any[];
  const html = itemList(member, cat, [], items, [], [], new URLSearchParams('show=all&view=table'), 2, 1, 24);
  assert.match(html, /<select name="show">[\s\S]*<option value="all" selected>All<\/option>/);
  assert.match(html, /href="\/c\/A\/export\?show=all"/);
  assert.match(html, /<input type="hidden" name="show" value="all">/);
  assert.match(html, /<span class="status">In service<\/span>/);
  assert.equal((html.match(/class="status"/g) ?? []).length, 1);
  assert.match(itemList(member, cat, [], [], [], [], new URLSearchParams('show=wishlist'), 0, 1, 24), /No matching items/);
});

test('item Status section: badge, provenance, checklist; editors get the form', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '', status: 'sold', acquired_from: '<b>Dealer</b>',
    departed_to: 'Buyer', departed_on: '2026-12-01', included: ['box', 'service_cards'] } as any;
  const edit = itemDetail(cat, [], item, [], [], [], [], editorA);
  assert.match(edit, /<h1>T<\/h1><p><span class="status">Sold<\/span><\/p>/);
  assert.match(edit, /<section class="section" id="status"><h2>Status and provenance<\/h2>/);
  assert.match(edit, /Came from<\/dt><dd>&lt;b&gt;Dealer&lt;\/b&gt;/);
  assert.match(edit, /Went to<\/dt><dd>Buyer, Dec 1, 2026/);
  assert.match(edit, /Included<\/dt><dd>Box, Service cards/);
  assert.match(edit, /<form method="post" action="\/c\/A\/i\/status"/);
  assert.match(edit, /<option value="sold" selected>Sold<\/option>/);
  assert.match(edit, /name="included" value="box" checked/);
  assert.doesNotMatch(edit, /name="included" value="papers" checked/);
  const view = itemDetail(cat, [], { ...item, status: 'owned', included: [] }, [], [], [], [], member);
  assert.doesNotMatch(view, /class="status"|action="\/c\/A\/i\/status"/);
  assert.match(view, /Included<\/dt><dd>Nothing recorded/);
});

test('todayIn uses the configured zone, not UTC', async () => {
  const { todayIn } = await import('../lib/model.ts');
  // 01:30 UTC on Dec 28 is still Dec 27 in Chicago.
  assert.equal(todayIn('America/Chicago', new Date('2026-12-28T01:30:00Z')), '2026-12-27');
  assert.equal(todayIn('UTC', new Date('2026-12-28T01:30:00Z')), '2026-12-28');
});

test('wearStats counts total, last worn and recent wears', async () => {
  const { wearStats } = await import('../lib/model.ts');
  assert.deepEqual(wearStats(['2026-12-27', '2026-11-28', '2026-11-27', '2026-09-29', '2026-01-01'], '2026-12-27'),
    { total: 5, last: '2026-12-27', last30: 2, last90: 4, wornToday: true });
  assert.deepEqual(wearStats([], '2026-12-27'), { total: 0, last: null, last30: 0, last90: 0, wornToday: false });
});

test('accuracyWarning: average of the last 3 checks beyond 10 s/day', async () => {
  const { accuracyWarning } = await import('../lib/model.ts');
  const c = (...n: number[]) => n.map((seconds_per_day) => ({ seconds_per_day }));
  assert.equal(accuracyWarning(c(12, 11, 9, -50)), 10.7);
  assert.equal(accuracyWarning(c(-12, -11, -9)), -10.7);
  assert.equal(accuracyWarning(c(10, 10, 10)), null);
  assert.equal(accuracyWarning(c(40, 40)), null);
});

test('rotationRows: never worn first, then longest unworn', async () => {
  const { rotationRows } = await import('../lib/model.ts');
  const item = (id: string) => ({ id, category_id: 'A', title: id, created_at: '' });
  const rows = rotationRows([item('b'), item('a'), item('c'), item('d')],
    new Map([['b', ['2026-12-20', '2026-10-01']], ['c', ['2026-12-27']], ['d', ['2026-11-01']]]), new Map([['c', 2.5]]), '2026-12-27');
  assert.deepEqual(rows.map((r) => [r.item.id, r.daysSince, r.last90, r.wornToday, r.accuracy]),
    [['a', null, 0, false, null], ['d', 56, 1, false, null], ['b', 7, 2, false, null], ['c', 0, 1, true, 2.5]]);
});

test('accuracyFromForm validates date, seconds per day and note', async () => {
  const { accuracyFromForm } = await import('../lib/model.ts');
  const form = (over: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({ checked_on: '2026-12-20', seconds_per_day: '+3.5', note: ' Bench ', ...over })) f.set(k, v);
    return f;
  };
  assert.deepEqual(accuracyFromForm(form({}), '2026-12-27'), { checked_on: '2026-12-20', seconds_per_day: '3.5', note: 'Bench' });
  assert.equal(accuracyFromForm(form({ note: '', seconds_per_day: '-2' }), '2026-12-27').note, null);
  const bad: Record<string, string>[] = [{ checked_on: '2026-12-28' }, { seconds_per_day: '' }, { seconds_per_day: '1.25' }, { seconds_per_day: 'x' }];
  for (const over of bad) assert.throws(() => accuracyFromForm(form(over), '2026-12-27'), JSON.stringify(over));
});

const watchCat = { id: 'A', name: 'Watches', icon_path: null, icon_title: null, hide_name: false, position: 0, tracks_accuracy: true } as any;
const ringCat = { ...watchCat, name: 'Rings', tracks_accuracy: false };

test('item page: wear button and undo for editors, accuracy only where tracked', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '', status: 'owned' } as any;
  const today = (await import('../lib/model.ts')).todayIn();
  const checks = [{ id: 'k1', item_id: 'i', checked_on: '2026-12-20', seconds_per_day: '12', note: 'Bench', created_at: '' },
    { id: 'k2', item_id: 'i', checked_on: '2026-12-10', seconds_per_day: '11', note: null, created_at: '' },
    { id: 'k3', item_id: 'i', checked_on: '2026-12-01', seconds_per_day: '10', note: null, created_at: '' }];
  const fresh = itemDetail(watchCat, [], item, [], [], [], [], editorA, '', [], [], [], [], [], checks);
  assert.match(fresh, /<section class="section" id="wear"><h2>Wear<\/h2>/);
  assert.match(fresh, /<form method="post" action="\/c\/A\/i\/wear"><button class="button">Wore it today<\/button>/);
  assert.match(fresh, /<section class="section" id="accuracy"><h2>Accuracy<\/h2>/);
  assert.match(fresh, /Running \+11 s\/day over the last 3 checks/);
  assert.match(fresh, /action="\/c\/A\/i\/accuracy\/k1\/delete"/);
  assert.match(fresh, /name="accuracy_spd"/, 'service form asks for accuracy');
  const worn = itemDetail(watchCat, [], item, [], [], [], [], editorA, '', [], [], [], [], [today], []);
  assert.match(worn, /Done: Wore it today[\s\S]*action="\/c\/A\/i\/wear\/undo"/);
  const ring = itemDetail(ringCat, [], item, [], [], [], [], editorA, '', [], [], [], [], [], checks);
  assert.doesNotMatch(ring, /id="accuracy"|name="accuracy_spd"/);
  assert.match(ring, /Wore it today/);
  const view = itemDetail(watchCat, [], item, [], [], [], [], member, '', [], [], [], [], [], checks);
  assert.doesNotMatch(view, /\/wear"|\/accuracy"/);
  assert.match(view, /\+12 s\/day/);
  const sold = itemDetail(watchCat, [], { ...item, status: 'sold' }, [], [], [], [], editorA);
  assert.doesNotMatch(sold, /Wore it today/);
});

test('rotation page lists rows with wear buttons and a category filter', async () => {
  const { rotationPage } = await import('../lib/views.ts');
  const item = { id: 'i', category_id: 'A', title: 'Sub <1>', created_at: '' };
  const rows = [{ item, last: null, daysSince: null, last90: 0, wornToday: false, accuracy: 3.5 },
    { item: { ...item, id: 'j', title: 'Worn' }, last: '2026-12-27', daysSince: 0, last90: 1, wornToday: true, accuracy: null }];
  const html = rotationPage(rows, [watchCat, ringCat], 'A', editorA);
  assert.match(html, /<h1>Rotation<\/h1>/);
  assert.match(html, /<select name="c">[\s\S]*<option value="A" selected>Watches<\/option>/);
  assert.match(html, /href="\/c\/A\/i">Sub &lt;1&gt;<\/a>[\s\S]*Never worn[\s\S]*\+3\.5 s\/day/);
  assert.match(html, /action="\/c\/A\/i\/wear"[\s\S]*name="next" value="\/rotation\?c=A"/);
  assert.match(html, /Worn today/);
  assert.doesNotMatch(rotationPage(rows, [watchCat], '', member), /action="\/c\/A\/i\/wear"/);
  assert.match(rotationPage([], [watchCat], '', member), /No owned items to rotate/);
});

test('category editor offers accuracy tracking; Due soon shows accuracy warnings', async () => {
  const { categoryEditor, categoryGrid } = await import('../lib/views.ts');
  assert.match(categoryEditor(watchCat), /<input type="checkbox" name="tracks_accuracy" checked> Track accuracy/);
  assert.doesNotMatch(categoryEditor(ringCat), /name="tracks_accuracy" checked/);
  const item = { id: 'i', category_id: 'A', title: 'Sub', created_at: '' };
  const html = categoryGrid(member, [watchCat], undefined, [], [{ item, average: -12.3 }]);
  assert.match(html, /Due soon[\s\S]*href="\/c\/A\/i#accuracy">Sub<\/a>[\s\S]*Running -12\.3 s\/day/);
});

test('category Today Action Text replaces Wore it today', async () => {
  const { categoryEditor, itemDetail, itemList, rotationPage } = await import('../lib/views.ts');
  const rodCat = { ...ringCat, id: 'A', name: 'Rods', today_action: 'Fished <with> it today' };
  assert.match(categoryEditor(rodCat), /<label>Today Action Text<input name="today_action" value="Fished &lt;with&gt; it today" maxlength="60"/);
  assert.match(categoryEditor(watchCat), /name="today_action" value="" maxlength="60" placeholder="Wore it today"/);
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '', status: 'owned' } as any;
  assert.match(itemDetail(rodCat, [], item, [], [], [], [], editorA), /<button class="button">Fished &lt;with&gt; it today<\/button>/);
  const row = { item, last: null, daysSince: null, last90: 0, wornToday: false, accuracy: null };
  assert.match(rotationPage([row], [rodCat], '', editorA), /Fished &lt;with&gt; it today<\/button>/);
  // Custom text switches worn wording to used.
  const rod = itemDetail(rodCat, [], item, [], [], [], [], editorA);
  assert.match(rod, /<h2>Use<\/h2>[\s\S]*<dt>Times used<\/dt>[\s\S]*<dt>Last used<\/dt>/);
  assert.doesNotMatch(rod, /worn|Wear</i);
  const rows = [row, { ...row, daysSince: 0 }, { ...row, daysSince: 3 }];
  assert.match(rotationPage(rows, [rodCat], '', member), /Never used[\s\S]*Used today[\s\S]*3 days since used/);
  assert.match(itemDetail(watchCat, [], item, [], [], [], [], editorA), /<h2>Wear<\/h2>[\s\S]*<dt>Times worn<\/dt>/);
  // Gallery corner toggle: posts wear, or undo when already done today.
  const params = new URLSearchParams({ q: 'x' });
  const list = itemList(editorA, rodCat, [], [item], [], [], params, 1, 1, 50);
  assert.match(list, /<form method="post" action="\/c\/A\/i\/wear" class="corner-action"><input type="hidden" name="next" value="\/c\/A\?q=x">/);
  assert.match(list, /<button class="corner-button" aria-pressed="false" aria-label="Fished &lt;with&gt; it today" title="Fished &lt;with&gt; it today">/);
  const done = itemList(editorA, rodCat, [], [item], [], [], params, 1, 1, 50, [], undefined, [], undefined, new Set(['i']));
  assert.match(done, /action="\/c\/A\/i\/wear\/undo" class="corner-action"[\s\S]*aria-pressed="true" aria-label="Undo: Fished/);
  assert.doesNotMatch(itemList(member, rodCat, [], [item], [], [], params, 1, 1, 50), /corner-action/, 'viewers get no toggle');
  assert.doesNotMatch(itemList(editorA, rodCat, [], [{ ...item, status: 'sold' }], [], [], params, 1, 1, 50), /corner-action/);
});

test('page head links the manifest, touch icon and theme color', async () => {
  const { page } = await import('../lib/views.ts');
  const html = page('T', '');
  assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon.png">/);
  assert.match(html, /<meta name="theme-color" content="#[0-9a-f]{6}">/);
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) assert.ok(readFileSync(`public${icon.src}`).length, icon.src);
  assert.deepEqual(manifest.icons.map((i: { sizes: string }) => i.sizes), ['192x192', '512x512']);
});

test('item photos: camera input, thumbnails in grid and gallery', async () => {
  const { itemDetail, itemList } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'Watches', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '', status: 'owned' } as any;
  const withThumb = { id: 'p1', item_id: 'i', path: 'i/a.jpg', thumb_path: 'i/b.webp', filename: 'a.jpg', is_cover: true, created_at: '' };
  const noThumb = { ...withThumb, id: 'p2', thumb_path: null, is_cover: false };
  const detail = itemDetail(cat, [], item, [], [withThumb, noThumb], [], [], editorA);
  assert.match(detail, /<input type="file" name="camera" accept="image\/\*" capture="environment"/);
  assert.match(detail, /data-thumbs/);
  assert.match(detail, /<a href="\/media\/item\/p1" [^>]*><img src="\/media\/item\/p1\?thumb"/);
  assert.match(detail, /<img src="\/media\/item\/p2"/, 'no thumbnail: original');
  const list = itemList(member, cat, [], [item], [], [withThumb], new URLSearchParams(), 1, 1, 50);
  assert.match(list, /src="\/media\/item\/p1\?thumb"/);
});

test('fonts are self-hosted and every page links Privacy', async () => {
  const { page } = await import('../lib/views.ts');
  const html = page('T', '');
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/);
  assert.match(html, /<footer class="site-footer">[\s\S]*<a href="\/privacy">Privacy<\/a>/);
  const { readFileSync } = await import('node:fs');
  const css = readFileSync('public/site.css', 'utf8');
  const urls = [...css.matchAll(/url\("(\/fonts\/[^"]+\.woff2)"\)/g)].map((m) => m[1]);
  assert.equal(urls.length, 2);
  for (const u of urls) assert.ok(readFileSync(`public${u}`).length > 1000, u);
  assert.match(readFileSync('public/fonts/OFL.txt', 'utf8'), /SIL OPEN FONT LICENSE/);
});

test('public home page pitches the app without member links', async () => {
  const { homePage } = await import('../lib/views.ts');
  const html = homePage();
  assert.match(html, /Know what you own, what it's worth, and when it needs care\./);
  assert.match(html, /href="\/sign-in"[\s\S]*href="\/blog"/);
  assert.doesNotMatch(html, /href="\/rotation"|href="\/sharing"|Sign out/);
});

test('privacy page names the services, cookies and contact', async () => {
  const { privacyPage } = await import('../lib/views.ts');
  const html = privacyPage();
  for (const s of ['Supabase', 'Vercel', 'Proton', 'utterances', 'safe@zeitsafe.com', 'Cookies'])
    assert.ok(html.includes(s), s);
  assert.match(html, /href="mailto:safe@zeitsafe.com"/);
  assert.doesNotMatch(html, /Google Fonts|analytics provider/);
});

test('collection insurance report lives under Settings', async () => {
  const { page, categoryGrid } = await import('../lib/views.ts');
  assert.match(page('T', '', member), /<summary>Settings<\/summary>[\s\S]*<a href="\/report">Insurance report<\/a>[\s\S]*<\/details>/);
  assert.match(page('T', '', member, true), /<details class="settings" open>/);
  assert.doesNotMatch(categoryGrid(member, []), /href="\/report"/);
  const ownerMember = { ...member, role: 'owner' } as typeof member;
  assert.doesNotMatch(categoryGrid(ownerMember, []), /Manage categories/);
});

test('tables sort by column: header buttons, raw sort keys on formatted cells', async () => {
  const { itemList, itemDetail, categoryGrid } = await import('../lib/views.ts');
  const cat = { id: 'A', name: 'W', icon_path: null, icon_title: null, hide_name: false, position: 0 };
  const item = { id: 'i', category_id: 'A', title: 'T', created_at: '' };
  const values = [{ item_id: 'i', field_id: 'f4', value_number: '1000', value_currency: 'USD' }, { item_id: 'i', field_id: 'f5', value_date: '2026-03-04' }];
  const list = itemList(member, cat, reportFields, [item], values as any, [], new URLSearchParams('view=table'), 1, 1, 24);
  assert.match(list, /<th><button type="button" class="text-button" data-sort>Name<\/button><\/th>/);
  assert.match(list, /<td data-sort="1000">USD\s1,000\.00<\/td>/);
  assert.match(list, /<td data-sort="2026-03-04">Mar 4, 2026<\/td>/);
  const detail = itemDetail(cat, [], item, [], [], [], [], member, '', [], [], [valuation('v1', '900', '2026-01-01')]);
  assert.match(detail, /data-sort>As of<\/button>[\s\S]*<td data-sort="2026-01-01">Jan 1, 2026<\/td><td data-sort="900">/);
  const accuracy = itemDetail({ ...cat, tracks_accuracy: true } as any, [], item, [], [], [], [], member, '', [], [], [], [], [], [{ id: 'c', item_id: 'i', checked_on: '2026-02-01', seconds_per_day: '-1.5', note: null, created_at: '' }]);
  assert.match(accuracy, /data-sort>Rate<\/button>[\s\S]*<td data-sort="-1.5">/);
  const summary = { rows: [{ currency: 'USD', value: 2500, cost: 2000, gain: 500 }], valued: 1, atCost: 0, missing: 0 };
  const grid = categoryGrid(member, [cat], { byCategory: new Map([['A', summary]]), overall: summary } as any);
  assert.match(grid, /data-sort>Current value<\/button>[\s\S]*<td data-sort="2500">/);
});

test('liveStamp is stable for the same page and changes with content', async () => {
  const { liveStamp } = await import('../lib/views.ts');
  assert.equal(liveStamp('<p>a</p>'), liveStamp('<p>a</p>'));
  assert.notEqual(liveStamp('<p>a</p>'), liveStamp('<p>b</p>'));
  assert.match(liveStamp('<p>a</p>'), /^<span hidden data-live="[0-9a-f]{16}"><\/span>$/);
});

test('a shared collection page names its owner and offers no new category', async () => {
  const { categoryGrid } = await import('../lib/views.ts');
  const cats = [{ id: 'A', name: 'Watches' }] as never;
  assert.match(categoryGrid(member, cats), /<h1>My Collection<\/h1>/);
  const shared = categoryGrid(member, [], undefined, [], [], { user_id: 'u1', email: '<ann>' });
  assert.match(shared, /<h1>Shared by &lt;ann&gt;<\/h1>/);
  assert.doesNotMatch(shared, /categories\/new/);
  assert.match(categoryGrid(member, []), /href="\/categories\/new"/, 'everyone can start a collection');
});

// Filters rows by eq/in like PostgREST; enough for rotationGet.
function tableDb(tables: Record<string, Record<string, unknown>[]>) {
  return {
    from(table: string) {
      let rows = tables[table] ?? [];
      const q = {
        select: () => q, order: () => q,
        eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return q; },
        in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; },
        range: async () => ({ data: rows, error: null }),
        then: (done: (r: unknown) => unknown) => done({ data: rows, error: null }),
      };
      return q;
    },
  } as never;
}

test('rotation lists only the member\'s own items, under Settings', async () => {
  const { rotationGet } = await import('../lib/wear.ts');
  const db = tableDb({
    categories: [{ id: 'A', name: 'Mine', owner_id: 'm' }, { id: 'b0000000-0000-0000-0000-000000000002', name: 'Shared', owner_id: 'x' }],
    items: [{ id: 'i1', title: 'Own watch', category_id: 'A', status: 'owned' },
      { id: 'i2', title: 'Shared watch', category_id: 'b0000000-0000-0000-0000-000000000002', status: 'owned' }],
    wear_log: [], accuracy_checks: [],
  });
  const me = { user_id: 'm', email: 'm', role: 'member', access: { A: 'owner', 'b0000000-0000-0000-0000-000000000002': 'editor' } } as never;
  const html = await (await rotationGet(db, me, new URL('http://x/rotation'))).text();
  assert.match(html, /Own watch/);
  assert.doesNotMatch(html, /Shared watch|>Shared</);
  assert.match(html, /<details class="settings" open>/);
  const other = await (await rotationGet(db, me, new URL('http://x/rotation?c=b0000000-0000-0000-0000-000000000002'))).text();
  assert.doesNotMatch(other, /Shared watch/, 'a shared category in ?c= shows nothing');
});
