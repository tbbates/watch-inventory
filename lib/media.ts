import { ownerPost, publicPost } from './blog.ts';
import { requireEditor } from './collection.ts';
import { ensure, HttpError, noCache, redirect, requireCategoryOwner, requireSiteOwner } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, InputError, photoPaths, uuid, value } from './model.ts';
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
  else if (kind === 'category-icon') requireCategoryOwner(member, id);
  else requireSiteOwner(member);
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
    // Optional small copy made in the browser; same item folder, checked like the original.
    let thumb_path: string | null = value(form, 'thumb_path') || null;
    if (thumb_path) {
      if (!allowedPath.test(thumb_path) || !thumb_path.startsWith(`${id}/`) || thumb_path === path) {
        throw new InputError('This thumbnail does not belong to the selected record.');
      }
      if (!ensure(await bucket.info(thumb_path))) thumb_path = null;
    }
    const existing = ensure(await db.from('item_photos').select('id, thumb_path').eq('path', path).maybeSingle()) as
      { id: string; thumb_path: string | null } | null;
    if (!existing) {
      const result = await db.from('item_photos').insert({ item_id: id, path, filename, thumb_path });
      if (result.error?.code !== '23505') ensure(result);
    } else if (thumb_path && !existing.thumb_path) {
      ensure(await db.from('item_photos').update({ thumb_path }).eq('id', existing.id).is('thumb_path', null));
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
    ensure(await db.storage.from('watch-photos').remove(photoPaths([photo])));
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
    const photos = (ensure(await db.from('item_photos').select('id,path,thumb_path').eq('item_id', itemId).in('id', ids)) ?? []) as
      { id: string; path: string; thumb_path: string | null }[];
    if (photos.length) {
      ensure(await db.storage.from('watch-photos').remove(photoPaths(photos)));
      ensure(await db.from('item_photos').delete().eq('item_id', itemId).in('id', photos.map((p) => p.id)));
    }
  }
  return redirect(`/c/${categoryId}/${itemId}`);
}

// Item photo files never change under their id, so the browser may keep them a day.
const keepADay = { ...noCache, 'Cache-Control': 'private, max-age=86400' };

function imageResponse(image: Blob, headers = noCache) {
  const type = image.type?.split(';')[0] || '';
  if (!Object.hasOwn(types, type)) return new Response(null, { status: 404, headers: noCache });
  return new Response(image.stream(), {
    headers: { ...headers, 'Content-Type': type, 'Content-Security-Policy': "default-src 'none'; sandbox" },
  });
}

export async function photoGet(db: Database, member: Member | null, kind: string, id: string, thumb = false) {
  let path = null;
  if (kind === 'item' && member) {
    const photo = ensure(await db.from('item_photos').select('path, thumb_path').eq('id', id).maybeSingle()) as
      { path: string; thumb_path: string | null } | null;
    path = (thumb && photo?.thumb_path) || photo?.path || null;
  } else if (kind === 'inbox' && member) {
    const photo = ensure(await db.from('inbox_photos').select('path, thumb_path').eq('id', id).maybeSingle()) as
      { path: string; thumb_path: string | null } | null;
    path = (thumb && photo?.thumb_path) || photo?.path || null;
  } else if (kind === 'blog') {
    path = member?.role === 'owner'
      ? ensure(await db.from('blog_posts').select('image_path').eq('id', id).maybeSingle())?.image_path
      : (await publicPost(db, id, 'id'))?.image_path;
  }
  if (!path) return new Response(null, { status: 404, headers: noCache });
  const bucket = kind === 'item' ? 'watch-photos' : kind === 'inbox' ? 'photo-inbox' : 'blog-photos';
  const { data: image, error } = await db.storage.from(bucket).download(path);
  if (error || !image) return new Response(null, { status: 404, headers: noCache });
  return imageResponse(image, kind === 'blog' ? noCache : keepADay);
}

export async function iconGet(db: Database, member: Member | null, categoryId: string) {
  if (!member) return new Response(null, { status: 404, headers: noCache });
  const path = (ensure(await db.from('categories').select('icon_path').eq('id', categoryId).maybeSingle()) as { icon_path: string | null } | null)?.icon_path;
  if (!path) return new Response(null, { status: 404, headers: noCache });
  const { data: image, error } = await db.storage.from('category-icons').download(path);
  if (error || !image) return new Response(null, { status: 404, headers: noCache });
  return imageResponse(image);
}

// GET /thumbnails: photos the member can edit that still have no thumbnail, for
// the browser to make and upload. Press again for the next batch.
export async function thumbnailsGet(db: Database, member: Member) {
  const rows = (ensure(await db.from('item_photos').select('id, item_id, path, filename, items!inner(category_id)')
    .is('thumb_path', null).order('created_at').limit(500)) ?? []) as unknown as
    { id: string; item_id: string; path: string; filename: string; items: { category_id: string } }[];
  return Response.json(rows.filter((r) => canEdit(member, r.items.category_id)).map((r) => ({ id: r.id, path: r.path, filename: r.filename,
    upload: `/c/${r.items.category_id}/${r.item_id}/upload` })), { headers: noCache });
}
