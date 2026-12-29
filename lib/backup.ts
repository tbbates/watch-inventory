import { strToU8, Zip, ZipPassThrough } from 'fflate';
import { ensure, html, HttpError, noCache } from './http.ts';
import type { Database } from './http.ts';
import type { Member } from './model.ts';
import { page, restorePage } from './views.ts';

export const manifestVersion = 2;

type Row = Record<string, unknown>;
export type Manifest = Record<string, unknown>;
export type StoredObject = { bucket: string; path: string };

// Manifest key, table, and the columns that order its rows.
const tables: [string, string, string[]][] = [
  ['categories', 'categories', ['id']],
  ['fields', 'category_fields', ['id']],
  ['items', 'items', ['id']],
  ['values', 'item_values', ['item_id', 'field_id']],
  ['valuations', 'item_valuations', ['id']],
  ['service', 'service_records', ['id']],
  ['wear', 'wear_log', ['item_id', 'worn_on']],
  ['accuracy', 'accuracy_checks', ['id']],
  ['tags', 'tags', ['id']],
  ['item_tags', 'item_tags', ['item_id', 'tag_id']],
  ['item_parts', 'item_parts', ['setup_id', 'part_id']],
  ['photos', 'item_photos', ['id']],
  ['journal', 'journal_entries', ['id']],
  ['journal_sources', 'journal_sources', ['id']],
  ['attachments', 'attachments', ['id']],
  ['blog_posts', 'blog_posts', ['id']],
  ['members', 'members', ['user_id']],
  ['member_categories', 'member_categories', ['user_id', 'category_id']],
  ['collection_invites', 'collection_invites', ['invited_by', 'email']],
  ['invite_categories', 'invite_categories', ['invited_by', 'email', 'category_id']],
];

const safePath = /^(?!.*\.\.)[a-z0-9][a-z0-9/._-]*$/i;

// Every stored file the manifest's rows point at.
export function backupObjects(manifest: Manifest): StoredObject[] {
  const paths = (rows: unknown, key: string, bucket: string) =>
    ((rows ?? []) as Row[]).map((row) => row[key]).filter((path): path is string => typeof path === 'string' && !!path)
      .map((path) => ({ bucket, path }));
  return [
    ...paths(manifest.photos, 'path', 'watch-photos'),
    ...paths(manifest.photos, 'thumb_path', 'watch-photos'),
    ...paths(manifest.attachments, 'path', 'attachments'),
    ...paths(manifest.blog_posts, 'image_path', 'blog-photos'),
    ...paths(manifest.categories, 'icon_path', 'category-icons'),
  ];
}

export function objectEntry({ bucket, path }: StoredObject) {
  if (!safePath.test(path)) throw new Error('Invalid storage path in backup.');
  return `storage/${bucket}/${path}`;
}

async function exportRows(db: Database, table: string, order: string[]) {
  const rows: Row[] = [];
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    let query = db.from(table).select('*');
    for (const column of order) query = query.order(column);
    const batch = (ensure(await query.range(offset, offset + limit - 1)) ?? []) as Row[];
    rows.push(...batch);
    if (batch.length < limit) return rows;
  }
}

// The member's own collection out of everything they can see: their categories
// and all below them, their tags, grants and invites. The blog goes with site Owners.
export function ownCollection(m: Manifest, member: Member): Manifest {
  const rows = (key: string) => (m[key] ?? []) as Row[];
  const cats = new Set(rows('categories').filter((r) => r.owner_id === member.user_id).map((r) => r.id));
  const items = new Set(rows('items').filter((r) => cats.has(r.category_id)).map((r) => r.id));
  const byCategory = (key: string) => rows(key).filter((r) => cats.has(r.category_id));
  const byItem = (key: string) => rows(key).filter((r) => items.has(r.item_id));
  const grants = byCategory('member_categories');
  const people = new Set(grants.map((g) => g.user_id));
  return {
    ...m,
    categories: rows('categories').filter((r) => cats.has(r.id)),
    fields: byCategory('fields'), items: byCategory('items'),
    values: byItem('values'), valuations: byItem('valuations'), service: byItem('service'),
    wear: byItem('wear'), accuracy: byItem('accuracy'),
    tags: rows('tags').filter((r) => r.owner_id === member.user_id),
    item_tags: byItem('item_tags'),
    item_parts: rows('item_parts').filter((r) => items.has(r.setup_id) && items.has(r.part_id)),
    photos: byItem('photos'), journal: byItem('journal'), journal_sources: byItem('journal_sources'),
    attachments: rows('attachments').filter((r) => cats.has(r.category_id) || items.has(r.item_id)),
    blog_posts: member.role === 'owner' ? rows('blog_posts') : [],
    members: rows('members').filter((r) => people.has(r.user_id)),
    member_categories: grants,
    collection_invites: rows('collection_invites').filter((r) => r.invited_by === member.user_id),
    invite_categories: rows('invite_categories').filter((r) => r.invited_by === member.user_id && cats.has(r.category_id)),
  };
}

// GET /export: inventory.json, every stored file, then storage.json with content types.
export async function exportCollection(db: Database, member: Member) {
  const all: Manifest = { version: manifestVersion, exported_at: new Date().toISOString() };
  const rows = await Promise.all(tables.map(([, table, order]) => exportRows(db, table, order)));
  tables.forEach(([key], i) => { all[key] = rows[i]; });
  const manifest = ownCollection(all, member);
  const objects = backupObjects(manifest);
  objects.forEach(objectEntry);

  const { readable: archive, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  let pending = Promise.resolve();
  const zip = new Zip((error, chunk) => {
    if (error) pending = pending.then(() => { throw error; });
    else if (chunk.length) pending = pending.then(() => writer.write(chunk));
  });
  const addText = async (name: string, text: string) => {
    const file = new ZipPassThrough(name);
    zip.add(file);
    file.push(strToU8(text), true);
    await pending;
  };

  async function streamArchive() {
    await addText('inventory.json', JSON.stringify(manifest, null, 2));
    const types: Record<string, string> = {};
    for (const object of objects) {
      const blob = ensure(await db.storage.from(object.bucket).download(object.path))!;
      types[objectEntry(object)] = blob.type?.split(';')[0] || 'application/octet-stream';
      const file = new ZipPassThrough(objectEntry(object));
      zip.add(file);
      const reader = blob.stream().getReader();
      try {
        for (;;) {
          const chunk = await reader.read();
          file.push(chunk.value ?? new Uint8Array(), chunk.done);
          await pending;
          if (chunk.done) break;
        }
      } finally {
        await reader.cancel();
      }
    }
    await addText('storage.json', JSON.stringify(types, null, 2));
    zip.end();
    await pending;
    await writer.close();
  }

  void streamArchive().catch(async (error) => {
    console.error('Collection export failed', error);
    zip.terminate();
    await writer.abort(error).catch(() => {});
  });
  return new Response(archive, {
    headers: {
      ...noCache,
      'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="zeitsafe-collection.zip"',
    },
  });
}

export function restoreGet(member: Member) {
  return html(page('Restore collection', restorePage(), member));
}

const restoreErrors: Record<string, [number, string]> = {
  '42501': [403, 'Finish two-factor sign-in, then try again.'],
  '22023': [422, 'This backup version is not supported. Download a new backup and try again.'],
  '55000': [409, 'Your collection is not empty. Restore only works on an empty collection.'],
};

// POST /restore/(check|apply|files), JSON bodies. Files go straight to storage on signed URLs.
export async function restorePost(db: Database, _member: Member, stage: string, request: Request) {
  const body = await request.json().catch(() => null) as { manifest?: Manifest; objects?: StoredObject[] } | null;
  if (!body) throw new HttpError(422, 'The backup could not be read.');

  if (stage === 'check' || stage === 'apply') {
    const { data, error } = await db.rpc('restore_collection', { manifest: body.manifest ?? {}, apply: stage === 'apply' });
    if (error) {
      const [status, message] = restoreErrors[error.code ?? ''] ?? [422, 'The backup does not match the database: ' + error.message];
      return Response.json({ error: message }, { status, headers: noCache });
    }
    return Response.json(data, { headers: noCache });
  }

  if (stage === 'files') {
    // Sign only paths the restored rows reference.
    const [photos, attachments, posts, categories] = await Promise.all([
      db.from('item_photos').select('path, thumb_path'),
      db.from('attachments').select('path').not('path', 'is', null),
      db.from('blog_posts').select('image_path').not('image_path', 'is', null),
      db.from('categories').select('icon_path').not('icon_path', 'is', null),
    ]);
    const known = new Set(backupObjects({
      version: manifestVersion, photos: ensure(photos) ?? [], attachments: ensure(attachments) ?? [],
      blog_posts: ensure(posts) ?? [], categories: ensure(categories) ?? [],
    }).map(objectEntry));
    const uploads = [];
    for (const object of (body.objects ?? []).slice(0, 50)) {
      const name = `storage/${object.bucket}/${object.path}`;
      if (!known.has(name)) continue;
      const signed = await db.storage.from(object.bucket).createSignedUploadUrl(object.path);
      // Uploaded by an earlier run that stopped partway.
      if ((signed.error as { code?: string } | null)?.code === 'KeyAlreadyExists') continue;
      uploads.push({ name, url: ensure(signed)!.signedUrl });
    }
    return Response.json({ uploads }, { headers: noCache });
  }
  throw new HttpError(404, 'That action is unavailable.');
}
