import { strToU8, Zip, ZipPassThrough } from 'fflate';
import { ownerPost, publicPost } from './blog.ts';
import { getWatch, requireEditor } from './collection.ts';
import { ensure, HttpError, noCache, redirect, requireOwner } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid, value } from './model.ts';
import type { Member, Photo } from './model.ts';

const types = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif',
};
const maxSize = 20 * 1024 * 1024;
const allowedPath = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|avif|gif)$/i;

export async function upload(db: Database, member: Member, kind: 'watch' | 'blog', id: string, form: FormData) {
  const watch = kind === 'watch';
  if (watch) {
    requireEditor(member);
    await getWatch(db, id);
  } else {
    requireOwner(member);
  }
  const post = watch ? null : await ownerPost(db, id);
  const bucket = db.storage.from(watch ? 'watch-photos' : 'blog-photos');
  const stage = value(form, 'stage');
  if (stage === 'prepare') {
    const mime = value(form, 'mime');
    const size = Number(value(form, 'size'));
    if (!Object.hasOwn(types, mime) || !Number.isInteger(size) || size <= 0 || size > maxSize) {
      throw new InputError('Choose a JPG, PNG, WebP, AVIF, or GIF image up to 20 MB.');
    }
    const path = `${id}/${crypto.randomUUID()}.${types[mime as keyof typeof types]}`;
    const signed = ensure(await bucket.createSignedUploadUrl(path));
    return Response.json({ path, url: signed!.signedUrl }, { headers: noCache });
  }
  if (stage !== 'complete') throw new HttpError(404, 'This upload action is unavailable.');
  const path = value(form, 'path');
  if (!allowedPath.test(path) || !path.startsWith(`${id}/`)) throw new InputError('This photo does not belong to the selected record.');
  const filename = value(form, 'filename', 255);
  if (!filename) throw new InputError('Choose a named image file.');
  const file = ensure(await bucket.info(path));
  if (!file) throw new HttpError(404, 'The photo upload could not be found.');
  if (watch) {
    const existing = ensure(await db.from('watch_photos').select('id').eq('path', path).maybeSingle());
    if (!existing) {
      const result = await db.from('watch_photos').insert({ watch_id: id, path, filename });
      if (result.error?.code !== '23505') ensure(result);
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

export async function photoAction(db: Database, member: Member, id: string, photoId: string, action: string) {
  requireEditor(member);
  const photo = ensure(await db.from('watch_photos').select('*').eq('id', photoId).eq('watch_id', id).maybeSingle()) as Photo | null;
  if (!photo) throw new HttpError(404, 'This photo could not be found.');
  if (action === 'cover') {
    ensure(await db.rpc('set_watch_cover', { photo_id: photo.id }));
  } else if (action === 'remove') {
    ensure(await db.storage.from('watch-photos').remove([photo.path]));
    ensure(await db.from('watch_photos').delete().eq('id', photo.id).eq('watch_id', id));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/watches/${id}`);
}

export async function photoGet(db: Database, member: Member | null, kind: string, id: string) {
  let path = null;
  if (kind === 'watch' && member) {
    path = ensure(await db.from('watch_photos').select('path').eq('id', id).maybeSingle())?.path;
  } else if (kind === 'blog') {
    path = member?.role === 'owner'
      ? ensure(await db.from('blog_posts').select('image_path').eq('id', id).maybeSingle())?.image_path
      : (await publicPost(db, id, 'id'))?.image_path;
  }
  if (!path) return new Response(null, { status: 404, headers: noCache });
  const bucket = db.storage.from(kind === 'watch' ? 'watch-photos' : 'blog-photos');
  const { data: image, error } = await bucket.download(path);
  const type = image?.type?.split(';')[0] || '';
  if (error || !image || !Object.hasOwn(types, type)) {
    return new Response(null, { status: 404, headers: noCache });
  }
  return new Response(image.stream(), {
    headers: {
      ...noCache, 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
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
  const [watches, photos, journal] = await Promise.all([
    exportRows(db, 'watches'),
    exportRows(db, 'watch_photos') as Promise<Photo[]>,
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
    manifest.push(strToU8(JSON.stringify({ watches, photos, journal }, null, 2)), true);
    await pending;
    for (const photo of photos) {
      if (!uuid(photo.id) || !allowedPath.test(photo.path)) throw new Error('Invalid photo path in inventory.');
      const image = ensure(await db.storage.from('watch-photos').download(photo.path));
      const filename = photo.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
      const file = new ZipPassThrough(`photos/${photo.watch_id}/${photo.id}-${filename}`);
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
      'Content-Disposition': 'attachment; filename="watch-inventory.zip"',
    },
  });
}
