import { strToU8, Zip, ZipPassThrough } from 'fflate';
import { ownerPost, publicPost } from './blog.ts';
import { requireEditor } from './collection.ts';
import { ensure, HttpError, noCache, redirect, requireOwner } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid, value } from './model.ts';
import type { ItemPhoto, Member } from './model.ts';

type UploadKind = 'item' | 'blog' | 'category-icon';

const types = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif', 'image/svg+xml': 'svg',
};
const photoMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
const iconMimes = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/avif'];
const maxSize = 20 * 1024 * 1024;
const allowedPath = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|avif|gif|svg)$/i;
const buckets: Record<UploadKind, string> = { item: 'watch-photos', blog: 'blog-photos', 'category-icon': 'category-icons' };

async function itemCategory(db: Database, id: string) {
  const item = ensure(await db.from('items').select('category_id').eq('id', id).maybeSingle()) as { category_id: string } | null;
  if (!item) throw new HttpError(404, 'This item could not be found.');
  return item.category_id;
}

export async function upload(db: Database, member: Member, kind: UploadKind, id: string, form: FormData) {
  if (kind === 'item') requireEditor(member, await itemCategory(db, id));
  else requireOwner(member);
  const post = kind === 'blog' ? await ownerPost(db, id) : null;
  const priorIcon = kind === 'category-icon'
    ? (ensure(await db.from('categories').select('icon_path').eq('id', id).maybeSingle()) as { icon_path: string | null } | null)?.icon_path
    : null;
  const bucket = db.storage.from(buckets[kind]);
  const allowed = kind === 'category-icon' ? iconMimes : photoMimes;

  const stage = value(form, 'stage');
  if (stage === 'prepare') {
    const mime = value(form, 'mime');
    const size = Number(value(form, 'size'));
    if (!allowed.includes(mime) || !Number.isInteger(size) || size <= 0 || size > maxSize) {
      throw new InputError('Choose a supported image up to 20 MB.');
    }
    const path = `${id}/${crypto.randomUUID()}.${types[mime as keyof typeof types]}`;
    const signed = ensure(await bucket.createSignedUploadUrl(path));
    return Response.json({ path, url: signed!.signedUrl }, { headers: noCache });
  }
  if (stage !== 'complete') throw new HttpError(404, 'This upload action is unavailable.');
  const path = value(form, 'path');
  if (!allowedPath.test(path) || !path.startsWith(`${id}/`)) throw new InputError('This image does not belong to the selected record.');
  const filename = value(form, 'filename', 255);
  if (!filename) throw new InputError('Choose a named image file.');
  const file = ensure(await bucket.info(path));
  if (!file) throw new HttpError(404, 'The image upload could not be found.');

  if (kind === 'item') {
    const existing = ensure(await db.from('item_photos').select('id').eq('path', path).maybeSingle());
    if (!existing) {
      const result = await db.from('item_photos').insert({ item_id: id, path, filename });
      if (result.error?.code !== '23505') ensure(result);
    }
  } else if (kind === 'category-icon') {
    if (priorIcon !== path) {
      ensure(await db.from('categories').update({ icon_path: path }).eq('id', id));
      if (priorIcon) {
        const cleanup = await bucket.remove([priorIcon]);
        if (cleanup.error) console.error('Could not remove the previous category icon.');
      }
    }
  } else if (post?.image_path !== path) {
    const saved = await db.from('blog_posts').update({ image_path: path }).eq('id', id)
      .filter('image_path', post?.image_path ? 'eq' : 'is', post?.image_path || null).select('id').maybeSingle();
    if (!ensure(saved)) throw new HttpError(409, 'The blog image changed during upload. Reload and try again.');
    if (post?.image_path) {
      const cleanup = await bucket.remove([post.image_path]);
      if (cleanup.error) console.error('Could not remove the previous blog photo.');
    }
  }
  return Response.json({ saved: true }, { headers: noCache });
}

export async function photoAction(db: Database, member: Member, categoryId: string, itemId: string, photoId: string, action: string) {
  requireEditor(member, categoryId);
  const photo = ensure(await db.from('item_photos').select('*').eq('id', photoId).eq('item_id', itemId).maybeSingle()) as ItemPhoto | null;
  if (!photo) throw new HttpError(404, 'This photo could not be found.');
  if (action === 'cover') {
    ensure(await db.rpc('set_item_cover', { photo_id: photo.id }));
  } else if (action === 'remove') {
    ensure(await db.storage.from('watch-photos').remove([photo.path]));
    ensure(await db.from('item_photos').delete().eq('id', photo.id).eq('item_id', itemId));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/c/${categoryId}/${itemId}`);
}

export async function photosRemove(db: Database, member: Member, categoryId: string, itemId: string, form: FormData) {
  requireEditor(member, categoryId);
  const ids = [...new Set(form.getAll('photo').filter((v): v is string => typeof v === 'string' && uuid(v)))];
  if (ids.length) {
    const photos = (ensure(await db.from('item_photos').select('id,path').eq('item_id', itemId).in('id', ids)) ?? []) as { id: string; path: string }[];
    if (photos.length) {
      ensure(await db.storage.from('watch-photos').remove(photos.map((p) => p.path)));
      ensure(await db.from('item_photos').delete().eq('item_id', itemId).in('id', photos.map((p) => p.id)));
    }
  }
  return redirect(`/c/${categoryId}/${itemId}`);
}

function imageResponse(image: Blob) {
  const type = image.type?.split(';')[0] || '';
  if (!Object.hasOwn(types, type)) return new Response(null, { status: 404, headers: noCache });
  return new Response(image.stream(), {
    headers: { ...noCache, 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; sandbox" },
  });
}

export async function photoGet(db: Database, member: Member | null, kind: string, id: string) {
  let path = null;
  if (kind === 'item' && member) {
    path = (ensure(await db.from('item_photos').select('path').eq('id', id).maybeSingle()) as { path: string } | null)?.path ?? null;
  } else if (kind === 'blog') {
    path = member?.role === 'owner'
      ? ensure(await db.from('blog_posts').select('image_path').eq('id', id).maybeSingle())?.image_path
      : (await publicPost(db, id, 'id'))?.image_path;
  }
  if (!path) return new Response(null, { status: 404, headers: noCache });
  const { data: image, error } = await db.storage.from(kind === 'item' ? 'watch-photos' : 'blog-photos').download(path);
  if (error || !image) return new Response(null, { status: 404, headers: noCache });
  return imageResponse(image);
}

export async function iconGet(db: Database, member: Member | null, categoryId: string) {
  if (!member) return new Response(null, { status: 404, headers: noCache });
  const path = (ensure(await db.from('categories').select('icon_path').eq('id', categoryId).maybeSingle()) as { icon_path: string | null } | null)?.icon_path;
  if (!path) return new Response(null, { status: 404, headers: noCache });
  const { data: image, error } = await db.storage.from('category-icons').download(path);
  if (error || !image) return new Response(null, { status: 404, headers: noCache });
  return imageResponse(image);
}

async function exportRows(db: Database, table: string) {
  const rows = [];
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    const batch = ensure(await db.from(table).select('*').order('id').range(offset, offset + limit - 1)) ?? [];
    rows.push(...batch);
    if (batch.length < limit) return rows;
  }
}

export async function exportCollection(db: Database, member: Member) {
  requireOwner(member);
  const [categories, fields, items, values, photos, journal] = await Promise.all([
    exportRows(db, 'categories'),
    exportRows(db, 'category_fields'),
    exportRows(db, 'items'),
    exportRows(db, 'item_values'),
    exportRows(db, 'item_photos') as Promise<ItemPhoto[]>,
    exportRows(db, 'journal_entries'),
  ]);
  const { readable: archive, writable } = new TransformStream<Uint8Array>();
  const writer = writable.getWriter();
  let pending = Promise.resolve();
  const zip = new Zip((error, chunk) => {
    if (error) pending = pending.then(() => { throw error; });
    else if (chunk.length) pending = pending.then(() => writer.write(chunk));
  });

  async function streamArchive() {
    const manifest = new ZipPassThrough('inventory.json');
    zip.add(manifest);
    manifest.push(strToU8(JSON.stringify({ categories, fields, items, values, photos, journal }, null, 2)), true);
    await pending;
    for (const photo of photos) {
      if (!uuid(photo.id) || !allowedPath.test(photo.path)) throw new Error('Invalid photo path in inventory.');
      const image = ensure(await db.storage.from('watch-photos').download(photo.path));
      const filename = photo.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const file = new ZipPassThrough(`photos/${photo.item_id}/${photo.id}-${filename}`);
      zip.add(file);
      const reader = image!.stream().getReader();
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
    zip.end();
    await pending;
    await writer.close();
  }

  void streamArchive().catch(async (error) => {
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
