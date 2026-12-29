import assert from 'node:assert/strict';
import test from 'node:test';
// Test owner of every category.
const allOwned = new Proxy({}, { get: () => 'owner' }) as any;

const item = '10000000-0000-0000-0000-0000000000a1';
const src = '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.webp';
const id = 'b0000000-0000-0000-0000-0000000000b1';

test('destination puts each target in its bucket and path shape', async () => {
  const { destination } = await import('../lib/inbox.ts');
  assert.deepEqual(destination({ kind: 'photos', item_id: item }, src, id), { bucket: 'watch-photos', path: `${item}/${id}.webp` });
  assert.deepEqual(destination({ kind: 'attachment', item_id: item }, src, id), { bucket: 'attachments', path: `i/${item}/${id}` });
  assert.deepEqual(destination({ kind: 'journal', item_id: item, entry_id: id }, src, id), { bucket: 'attachments', path: `i/${item}/${id}` });
  const post = '50000000-0000-0000-0000-000000000001';
  assert.deepEqual(destination({ kind: 'blog', post_id: post }, src, id), { bucket: 'blog-photos', path: `${post}/${id}.webp` });
});

test('attachmentName keeps an image extension so journals show the photo', async () => {
  const { attachmentName } = await import('../lib/inbox.ts');
  assert.equal(attachmentName('dial.webp', src), 'dial.webp');
  assert.equal(attachmentName('dial', src), 'dial.webp');
  assert.equal(attachmentName('dial.txt', src), 'dial.txt.webp');
});

test('inboxPathPattern accepts only member-folder image paths', async () => {
  const { inboxPathPattern } = await import('../lib/inbox.ts');
  assert.equal(inboxPathPattern.test(src), true);
  assert.equal(inboxPathPattern.test('../x.jpg'), false);
  assert.equal(inboxPathPattern.test(`${src}.svg`), false);
});

test('parseMoveForm keeps unique uuids and reads the action', async () => {
  const { parseMoveForm } = await import('../lib/inbox.ts');
  const form = new FormData();
  for (const v of [id, id, 'nope', item]) form.append('photo', v);
  form.set('to', 'photos');
  form.set('item', item);
  assert.deepEqual(parseMoveForm(form), { ids: [id, item], action: 'move', to: 'photos', item, note: '' });
  form.set('action', 'delete');
  assert.equal(parseMoveForm(form).action, 'delete');
});

test('inboxPage lists photos, never another target than the ones given', async () => {
  const { inboxPage } = await import('../lib/views.ts');
  const photo = { id, user_id: 'u', path: src, filename: '<b>dial.jpg', thumb_path: null, size: 10, created_at: '2026-12-28T00:00:00Z' };
  const html = inboxPage([photo], [{ id: item, label: 'Watches: Speedmaster' }], null);
  assert.ok(html.includes('data-upload="/photos/upload"') && html.includes('data-thumbs'));
  assert.ok(html.includes(`value="${id}"`) && html.includes(`src="/media/inbox/${id}?thumb"`));
  assert.ok(html.includes(`data-make-thumb="${id}"`));
  assert.ok(html.includes('&lt;b&gt;dial.jpg') && !html.includes('<b>dial'));
  assert.ok(html.includes(`<option value="${item}">Watches: Speedmaster</option>`));
  assert.ok(!html.includes('blog:'));
  const owner = inboxPage([photo], [], [{ id: 'p1', title: 'First' }]);
  assert.ok(owner.includes('<option value="blog:p1">Blog image: First</option>'));
  assert.ok(inboxPage([], [], null).includes('No photos yet'));
});

// Fake client: records calls, fails the named inbox step.
function fakeDb(fail: 'row' | 'storage') {
  const calls: string[] = [];
  const ok = { data: null, error: null };
  const bad = { data: null, error: { message: 'x', code: 'XX000' } };
  const db = {
    storage: { from: (bucket: string) => ({
      copy: async () => ok,
      remove: async () => { calls.push(`remove:${bucket}`); return fail === 'storage' && bucket === 'photo-inbox' ? bad : ok; },
    }) },
    from: (table: string) => ({
      insert: async () => { calls.push(`insert:${table}`); return ok; },
      delete: () => ({ eq: async () => { calls.push(`delete:${table}`); return fail === 'row' ? bad : ok; } }),
    }),
  };
  return { db, calls };
}

const photo = { id, user_id: 'u', path: src, filename: 'dial.webp', thumb_path: null, size: 10, created_at: '2026-12-28T00:00:00Z' };
const member = { role: 'owner', access: allOwned } as never;

for (const fail of ['row', 'storage'] as const) {
  test(`move counts as moved when inbox cleanup fails (${fail})`, async () => {
    const { moveInboxPhotos } = await import('../lib/inbox.ts');
    const { db, calls } = fakeDb(fail);
    const target = { kind: 'attachment', item_id: item } as const;
    const items = { data: { id: item, category_id: 'c' }, error: null };
    const real = db.from;
    db.from = ((t: string) => t === 'items' ? { select: () => ({ eq: () => ({ maybeSingle: async () => items }) }) }
      : t === 'inbox_photos' && !calls.includes('listed') ? (calls.push('listed'), { select: () => ({ in: async () => ({ data: [photo], error: null }) }) })
      : real(t)) as never;
    const [r] = await moveInboxPhotos(db as never, member, [id], target);
    assert.equal(r.moved, true);
    assert.ok(r.warning);
    assert.ok(calls.includes('insert:attachments'));
    if (fail === 'storage') assert.ok(!calls.includes('delete:inbox_photos'));
  });
}

test('a repeated id is moved once, never filed twice', async () => {
  const { moveInboxPhotos } = await import('../lib/inbox.ts');
  const { db, calls } = fakeDb('storage');
  const items = { data: { id: item, category_id: 'c' }, error: null };
  const real = db.from;
  db.from = ((t: string) => t === 'items' ? { select: () => ({ eq: () => ({ maybeSingle: async () => items }) }) }
    : t === 'inbox_photos' && !calls.includes('listed') ? (calls.push('listed'), { select: () => ({ in: async () => ({ data: [photo], error: null }) }) })
    : real(t)) as never;
  const results = await moveInboxPhotos(db as never, member, [id, id], { kind: 'attachment', item_id: item });
  assert.equal(results.length, 1);
  assert.equal(calls.filter((c) => c === 'insert:attachments').length, 1);
});

test('Photos page says item, not watch: not every collection is watches', async () => {
  const { inboxPage } = await import('../lib/views.ts');
  const html = inboxPage([], [], null);
  assert.ok(html.includes('move them to an item'));
  assert.ok(!/watch/i.test(html));
});

test('photo from a URL form on the Photos page and item page', async () => {
  const { inboxPage, photoFromUrl } = await import('../lib/views.ts');
  const inbox = inboxPage([], [], null);
  assert.ok(inbox.includes('action="/photos/url"') && inbox.includes('name="url"') && !inbox.includes('name="item"'));
  const onItem = photoFromUrl('/c/a/b', item);
  assert.ok(onItem.includes(`name="item" value="${item}"`) && onItem.includes('name="next" value="/c/a/b"'));
});

test('photo from a URL refuses private addresses before fetching', async () => {
  const { photosPost } = await import('../lib/inbox.ts');
  const form = new FormData();
  form.set('url', 'https://127.0.0.1/x.jpg');
  form.set('next', '/c/a/b');
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: allOwned } as any;
  const res = await photosPost({} as any, owner, 'url', form);
  assert.equal(res.status, 303);
  assert.match(res.headers.get('location')!, /^\/c\/a\/b\?message=That\+address\+is\+not\+public/);
});
