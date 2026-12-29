import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';

const cat = 'a0000000-0000-0000-0000-000000000001';
const item = '10000000-0000-0000-0000-0000000000a1';
const fixtures: Record<string, Record<string, unknown>[]> = {
  categories: [{ id: cat, name: 'Watches', icon_path: `${cat}/aaaaaaaa-0000-0000-0000-000000000001.svg` }],
  category_fields: [{ id: 'f1', category_id: cat, label: 'Maker' }],
  items: [{ id: item, category_id: cat, title: 'Speedmaster' }],
  item_values: [{ item_id: item, field_id: 'f1', value_text: 'Omega' }],
  wear_log: [{ item_id: item, worn_on: '2026-12-01' }],
  accuracy_checks: [{ id: 'a1', item_id: item, checked_on: '2026-12-01', seconds_per_day: '2.0' }],
  service_records: [{ id: 's1', item_id: item, serviced_on: '2026-03-01', work_done: 'Service' }],
  item_valuations: [{ id: 'v1', item_id: item, amount: '4200.00', currency: 'USD', as_of: '2026-06-01', source: 'appraisal', note: null }],
  tags: [{ id: 't1', name: 'Serviced', created_by: 'u1' }],
  item_tags: [{ item_id: item, tag_id: 't1' }],
  item_parts: [{ setup_id: 'i2', part_id: item }],
  item_photos: [{ id: 'p1', item_id: item, path: `${item}/bbbbbbbb-0000-0000-0000-000000000001.jpg`, filename: 'a.jpg', is_cover: true,
    thumb_path: `${item}/bbbbbbbb-0000-0000-0000-000000000002.webp` }],
  journal_entries: [{ id: 'e1', item_id: item, body: 'Serviced' }],
  journal_sources: [{ id: 's1', entry_id: 'e1', item_id: item, kind: 'plaud', ref: 'f_1' }],
  attachments: [
    { id: 'x1', item_id: item, entry_id: 'e1', path: `i/${item}/cccccccc-0000-0000-0000-000000000001`, filename: 'wrist.jpg', is_cover: true },
    { id: 'x2', category_id: cat, url: 'https://example.test/manual', label: 'Manual' },
  ],
  blog_posts: [{ id: 'b1', slug: 'first', image_path: 'b1/dddddddd-0000-0000-0000-000000000001.png' }],
  members: [{ user_id: 'u1', email: 'm@example.test', role: 'member' }],
  member_categories: [{ user_id: 'u1', category_id: cat, role: 'viewer' }],
  collection_invites: [{ email: 'new@example.test' }],
  invite_categories: [{ email: 'new@example.test', category_id: cat, role: 'editor' }],
};
const stored: Record<string, Blob> = {
  [`watch-photos/${item}/bbbbbbbb-0000-0000-0000-000000000001.jpg`]: new Blob(['photo'], { type: 'image/jpeg' }),
  [`watch-photos/${item}/bbbbbbbb-0000-0000-0000-000000000002.webp`]: new Blob(['thumb'], { type: 'image/webp' }),
  [`attachments/i/${item}/cccccccc-0000-0000-0000-000000000001`]: new Blob(['wrist'], { type: 'image/jpeg' }),
  ['blog-photos/b1/dddddddd-0000-0000-0000-000000000001.png']: new Blob(['blog'], { type: 'image/png' }),
  [`category-icons/${cat}/aaaaaaaa-0000-0000-0000-000000000001.svg`]: new Blob(['<svg/>'], { type: 'image/svg+xml' }),
};

// Just enough of the Supabase client for the export.
const fakeDb = {
  from(table: string) {
    const query = {
      select: () => query,
      order: () => query,
      range: async () => ({ data: fixtures[table], error: null }),
    };
    return query;
  },
  storage: { from: (bucket: string) => ({ download: async (path: string) => ({ data: stored[`${bucket}/${path}`], error: null }) }) },
} as never;

const owner = { user_id: 'o', email: 'o', role: 'owner', access: {} } as never;

test('export ZIP holds every table and stored file, and backupObjects finds them again', async () => {
  const { exportCollection, backupObjects, objectEntry } = await import('../lib/backup.ts');
  const response = await exportCollection(fakeDb, owner);
  const files = unzipSync(new Uint8Array(await response.arrayBuffer()));
  const manifest = JSON.parse(strFromU8(files['inventory.json']));
  assert.equal(manifest.version, 2);
  assert.deepEqual(manifest.attachments, fixtures.attachments);
  assert.deepEqual(manifest.blog_posts, fixtures.blog_posts);
  assert.deepEqual(manifest.member_categories, fixtures.member_categories);
  assert.deepEqual(manifest.invite_categories, fixtures.invite_categories);
  assert.deepEqual(manifest.photos, fixtures.item_photos);
  assert.deepEqual(manifest.tags, fixtures.tags);
  assert.deepEqual(manifest.journal_sources, fixtures.journal_sources);
  assert.deepEqual(manifest.item_tags, fixtures.item_tags);
  assert.deepEqual(manifest.item_parts, fixtures.item_parts);
  assert.deepEqual(manifest.valuations, fixtures.item_valuations);
  assert.deepEqual(manifest.service, fixtures.service_records);
  assert.deepEqual(manifest.wear, fixtures.wear_log);
  assert.deepEqual(manifest.accuracy, fixtures.accuracy_checks);

  const types = JSON.parse(strFromU8(files['storage.json']));
  const names = backupObjects(manifest).map(objectEntry);
  assert.equal(names.length, 5);
  for (const name of names) {
    const key = name.slice('storage/'.length);
    assert.equal(strFromU8(files[name]), await stored[key].text(), name);
    assert.equal(types[name], stored[key].type, name);
  }
});

test('export is owner only', async () => {
  const { exportCollection } = await import('../lib/backup.ts');
  const viewer = { user_id: 'm', email: 'm', role: 'member', access: {} } as never;
  await assert.rejects(exportCollection(fakeDb, viewer));
});

test('objectEntry rejects paths that climb out of the bucket', async () => {
  const { objectEntry } = await import('../lib/backup.ts');
  assert.throws(() => objectEntry({ bucket: 'attachments', path: '../secret' }));
  assert.throws(() => objectEntry({ bucket: 'attachments', path: '/abs' }));
});
