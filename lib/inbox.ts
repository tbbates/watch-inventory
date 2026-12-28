import { ensure, html, HttpError, noCache, redirect } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, InputError, isImageName, safeNext, uuid, value } from './model.ts';
import type { Member } from './model.ts';
import { checkImageUrl, extensions, fetchImage, FetchRefused, filenameFromUrl } from './photo-fetch.ts';
import type { ImageMime } from './photo-fetch.ts';
import { inboxPage, page } from './views.ts';

export const INBOX = 'photo-inbox';
export const inboxPathPattern = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|avif|gif)$/i;

export type InboxPhoto = { id: string; user_id: string; path: string; filename: string; thumb_path: string | null; size: number; created_at: string };
export type MoveTarget = { kind: 'photos'; item_id: string } | { kind: 'attachment'; item_id: string }
  | { kind: 'journal'; item_id: string; entry_id: string } | { kind: 'blog'; post_id: string };
export type MoveResult = { photo_id: string; moved: boolean; reason?: string; warning?: string; category_id?: string; item_id?: string; entry_id?: string; post_id?: string };

const extOf = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase();

export function destination(target: MoveTarget, sourcePath: string, id: string) {
  const ext = extOf(sourcePath);
  if (target.kind === 'photos') return { bucket: 'watch-photos', path: `${target.item_id}/${id}.${ext}` };
  if (target.kind === 'blog') return { bucket: 'blog-photos', path: `${target.post_id}/${id}.${ext}` };
  return { bucket: 'attachments', path: `i/${target.item_id}/${id}` };
}

export const attachmentName = (filename: string, sourcePath: string) =>
  isImageName(filename) ? filename : `${filename}.${extOf(sourcePath)}`;

export async function listInbox(db: Database, limit: number, before?: string) {
  let query = db.from('inbox_photos').select('*').order('created_at', { ascending: false }).limit(limit);
  if (before) query = query.lt('created_at', before);
  return (ensure(await query) ?? []) as InboxPhoto[];
}

export async function saveToInbox(db: Database, userId: string, bytes: Uint8Array, mime: ImageMime, filename: string) {
  const path = `${userId}/${crypto.randomUUID()}.${extensions[mime]}`;
  ensure(await db.storage.from(INBOX).upload(path, bytes, { contentType: mime, upsert: false }));
  const result = await db.from('inbox_photos').insert({ path, filename: filename.slice(0, 255), size: bytes.length }).select('id').single();
  if (result.error) {
    await db.storage.from(INBOX).remove([path]);
    ensure(result);
  }
  return (result.data as { id: string }).id;
}

type Checked = { category_id?: string; item_id?: string; entry_id?: string; post_id?: string };

// Access to the target, checked once for the whole batch.
async function checkTarget(db: Database, member: Member, target: MoveTarget, count: number): Promise<Checked> {
  if (target.kind === 'blog') {
    if (member.role !== 'owner') throw new HttpError(403, 'Only the owner can set a blog image.');
    if (count !== 1) throw new HttpError(422, 'Choose one photo for a blog image.');
    const post = ensure(await db.from('blog_posts').select('id').eq('id', target.post_id).maybeSingle());
    if (!post) throw new HttpError(404, 'No blog post with that id.');
    return { post_id: target.post_id };
  }
  const item = ensure(await db.from('items').select('id, category_id').eq('id', target.item_id).maybeSingle()) as
    { id: string; category_id: string } | null;
  if (!item) throw new HttpError(404, 'No item with that id is visible to you.');
  if (!canEdit(member, item.category_id)) throw new HttpError(403, "You don't have edit access for that item.");
  if (target.kind === 'journal') {
    const entry = ensure(await db.from('journal_entries').select('id').eq('id', target.entry_id).eq('item_id', item.id).maybeSingle());
    if (!entry) throw new HttpError(404, 'That journal entry is not on this item.');
    return { category_id: item.category_id, item_id: item.id, entry_id: target.entry_id };
  }
  return { category_id: item.category_id, item_id: item.id };
}

async function copyOut(db: Database, from: string, to: { bucket: string; path: string }) {
  const { error } = await db.storage.from(INBOX).copy(from, to.path, { destinationBucket: to.bucket });
  if (error) throw new Error('copy failed');
}

async function moveOne(db: Database, photo: InboxPhoto, target: MoveTarget): Promise<string | undefined> {
  const dest = destination(target, photo.path, crypto.randomUUID());
  await copyOut(db, photo.path, dest);
  const copied = [dest.path];
  let thumb: string | null = null;
  try {
    if (target.kind === 'photos' && photo.thumb_path) {
      const t = destination(target, photo.thumb_path, crypto.randomUUID());
      await copyOut(db, photo.thumb_path, t);
      thumb = t.path;
      copied.push(t.path);
    }
    if (target.kind === 'photos') {
      ensure(await db.from('item_photos').insert({ item_id: target.item_id, path: dest.path, filename: photo.filename, thumb_path: thumb }));
    } else if (target.kind === 'blog') {
      const old = ensure(await db.rpc('set_blog_image', { p_post: target.post_id, p_path: dest.path })) as string | null;
      // ponytail: a connector can't delete in blog-photos, so its old image file stays.
      if (old) {
        const cleanup = await db.storage.from('blog-photos').remove([old]);
        if (cleanup.error) console.error('Could not remove the previous blog photo.');
      }
    } else {
      ensure(await db.from('attachments').insert({ item_id: target.item_id, entry_id: target.kind === 'journal' ? target.entry_id : null,
        path: dest.path, filename: attachmentName(photo.filename, photo.path) }));
    }
  } catch (error) {
    const cleanup = await db.storage.from(dest.bucket).remove(copied);
    if (cleanup.error) console.error('Could not remove a copied photo after a failed move.');
    throw error;
  }
  // Filed from here on: cleanup failures warn, they don't fail the move.
  const removed = await db.storage.from(INBOX).remove([photo.path, ...(photo.thumb_path ? [photo.thumb_path] : [])]);
  if (removed.error) {
    console.error('Could not remove inbox files after a move.', (removed.error as { code?: string }).code);
    return 'Moved, but the inbox copy is still listed. Delete it from your inbox.';
  }
  const deleted = await db.from('inbox_photos').delete().eq('id', photo.id);
  if (deleted.error) {
    console.error('Could not delete the inbox row after a move.', deleted.error.code);
    return 'Moved, but the inbox entry could not be removed. Delete it from your inbox.';
  }
}

export async function moveInboxPhotos(db: Database, member: Member, ids: string[], target: MoveTarget): Promise<MoveResult[]> {
  ids = [...new Set(ids)];
  const checked = await checkTarget(db, member, target, ids.length);
  const photos = (ensure(await db.from('inbox_photos').select('*').in('id', ids)) ?? []) as InboxPhoto[];
  const results: MoveResult[] = [];
  for (const id of ids) {
    const photo = photos.find((p) => p.id === id);
    if (!photo) {
      results.push({ photo_id: id, moved: false, reason: 'Not in your inbox.' });
      continue;
    }
    try {
      const warning = await moveOne(db, photo, target);
      results.push({ photo_id: id, moved: true, ...checked, ...(warning ? { warning } : {}) });
    } catch (error) {
      console.error('Inbox move failed', (error as { code?: string }).code);
      results.push({ photo_id: id, moved: false, reason: error instanceof HttpError ? error.message : "Couldn't move it. Try again." });
    }
  }
  return results;
}

export async function deleteInboxPhotos(db: Database, ids: string[]) {
  const photos = (ensure(await db.from('inbox_photos').select('id, path, thumb_path').in('id', ids)) ?? []) as
    Pick<InboxPhoto, 'id' | 'path' | 'thumb_path'>[];
  if (!photos.length) return 0;
  ensure(await db.storage.from(INBOX).remove(photos.flatMap((p) => [p.path, ...(p.thumb_path ? [p.thumb_path] : [])])));
  ensure(await db.from('inbox_photos').delete().in('id', photos.map((p) => p.id)));
  return photos.length;
}

const PREVIEW_MAX = 200 * 1024;

export async function previewOf(db: Database, photo: InboxPhoto) {
  const path = photo.thumb_path ?? (photo.size <= PREVIEW_MAX ? photo.path : null);
  if (!path) return null;
  const { data, error } = await db.storage.from(INBOX).download(path);
  if (error || !data || data.size > PREVIEW_MAX) return null;
  const mimeType = data.type.split(';')[0];
  if (!Object.hasOwn(extensions, mimeType)) return null;
  return { data: Buffer.from(await data.arrayBuffer()).toString('base64'), mimeType };
}

export function parseMoveForm(form: FormData) {
  const ids = [...new Set(form.getAll('photo').filter((v): v is string => typeof v === 'string' && uuid(v)))].slice(0, 50);
  return { ids, action: (value(form, 'action', 10) === 'delete' ? 'delete' : 'move') as 'move' | 'delete',
    to: value(form, 'to', 60), item: value(form, 'item', 36), note: value(form, 'note', 12000) };
}

const back = (message: string) => redirect(`/photos?${new URLSearchParams({ message })}`);
const photoMimes = Object.keys(extensions);

async function editableItems(db: Database, member: Member) {
  const [items, categories] = await Promise.all([
    db.from('items').select('id, title, category_id').order('title'),
    db.from('categories').select('id, name').order('position'),
  ]);
  const names = new Map((ensure(categories) as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  return (ensure(items) as { id: string; title: string; category_id: string }[])
    .filter((i) => canEdit(member, i.category_id))
    .map((i) => ({ id: i.id, label: `${names.get(i.category_id) ?? 'Item'}: ${i.title}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// POST /photos/url: fetch into the inbox, then to the item's photos when one is given.
async function photoFromUrl(db: Database, member: Member, form: FormData) {
  const next = safeNext(value(form, 'next', 2000)) || '/photos';
  const done = (message: string) => redirect(`${next}?${new URLSearchParams({ message })}`);
  let id: string;
  try {
    // fetchImage does not validate; checkImageUrl must run first.
    const url = checkImageUrl(value(form, 'url', 2000));
    const { bytes, mime } = await fetchImage(url);
    id = await saveToInbox(db, member.user_id, bytes, mime, filenameFromUrl(url, mime));
  } catch (error) {
    if (error instanceof FetchRefused) return done(error.message);
    console.error('Photo from URL failed', (error as { code?: string }).code);
    return done("Couldn't save that photo. Try again.");
  }
  const item = value(form, 'item', 36);
  if (!uuid(item)) return done('Photo added to your inbox.');
  const [result] = await moveInboxPhotos(db, member, [id], { kind: 'photos', item_id: item });
  return done(result.moved ? (result.warning ?? 'Photo added.') : `Saved to your Photos inbox; ${result.reason}`);
}

// GET /photos
export async function photosGet(db: Database, member: Member, url: URL) {
  const [photos, items, posts] = await Promise.all([
    listInbox(db, 200),
    editableItems(db, member),
    member.role === 'owner' ? db.from('blog_posts').select('id, title').order('title') : Promise.resolve(null),
  ]);
  return html(page('Photos', inboxPage(photos, items, posts ? (ensure(posts) as { id: string; title: string }[]) : null,
    url.searchParams.get('message')?.slice(0, 240)), member, true));
}

// POST /photos/upload (prepare, complete, thumb) and /photos/move
export async function photosPost(db: Database, member: Member, action: string, form: FormData) {
  if (action === 'url') return await photoFromUrl(db, member, form);
  const bucket = db.storage.from(INBOX);
  if (action === 'upload') {
    const stage = value(form, 'stage');
    if (stage === 'prepare') {
      const mime = value(form, 'mime');
      const size = Number(value(form, 'size'));
      if (!photoMimes.includes(mime) || !Number.isInteger(size) || size <= 0 || size > 20 * 1024 * 1024) {
        throw new InputError('Choose a JPEG, PNG, WebP, AVIF or GIF image up to 20 MB.');
      }
      const path = `${member.user_id}/${crypto.randomUUID()}.${extensions[mime as ImageMime]}`;
      const signed = ensure(await bucket.createSignedUploadUrl(path));
      return Response.json({ path, url: signed!.signedUrl }, { headers: noCache });
    }
    const mine = (p: string) => inboxPathPattern.test(p) && p.startsWith(`${member.user_id}/`);
    if (stage === 'thumb') {
      const id = value(form, 'id', 36);
      const thumb = value(form, 'thumb_path');
      if (!uuid(id) || !mine(thumb) || !ensure(await bucket.info(thumb))) throw new InputError('This thumbnail is not in your inbox.');
      ensure(await db.from('inbox_photos').update({ thumb_path: thumb }).eq('id', id).is('thumb_path', null));
      return Response.json({ saved: true }, { headers: noCache });
    }
    if (stage !== 'complete') throw new HttpError(404, 'This upload action is unavailable.');
    const path = value(form, 'path');
    const filename = value(form, 'filename', 255);
    if (!mine(path) || !filename) throw new InputError('This image is not in your inbox.');
    const info = ensure(await bucket.info(path)) as { size?: number } | null;
    if (!info) throw new HttpError(404, 'The image upload could not be found.');
    let thumb: string | null = value(form, 'thumb_path') || null;
    if (thumb && (!mine(thumb) || thumb === path || !ensure(await bucket.info(thumb)))) thumb = null;
    const result = await db.from('inbox_photos').insert({ path, filename, thumb_path: thumb, size: info.size ?? 1 });
    if (result.error?.code !== '23505') ensure(result);
    return Response.json({ saved: true }, { headers: noCache });
  }
  if (action !== 'move') throw new HttpError(404, 'That action is unavailable.');
  const parsed = parseMoveForm(form);
  if (!parsed.ids.length) return back('Select at least one photo.');
  if (parsed.action === 'delete') return back(`Deleted ${await deleteInboxPhotos(db, parsed.ids)} photo(s).`);
  let target: MoveTarget;
  if (parsed.to.startsWith('blog:') && uuid(parsed.to.slice(5))) target = { kind: 'blog', post_id: parsed.to.slice(5) };
  else {
    if (!uuid(parsed.item)) return back('Choose an item.');
    if (parsed.to === 'photos' || parsed.to === 'attachment') target = { kind: parsed.to, item_id: parsed.item };
    else if (parsed.to === 'journal') {
      const item = ensure(await db.from('items').select('category_id').eq('id', parsed.item).maybeSingle()) as { category_id: string } | null;
      if (!item || !canEdit(member, item.category_id)) throw new HttpError(403, "You don't have edit access for that item.");
      const entry = ensure(await db.from('journal_entries').insert({ item_id: parsed.item, body: parsed.note || 'Photos from my inbox.' })
        .select('id').single()) as { id: string };
      target = { kind: 'journal', item_id: parsed.item, entry_id: entry.id };
    } else return back('Choose where to move the photos.');
  }
  const results = await moveInboxPhotos(db, member, parsed.ids, target);
  const failed = results.filter((r) => !r.moved);
  const warning = results.find((r) => r.warning)?.warning;
  return back(`Moved ${results.length - failed.length} photo(s).${failed.length ? ` ${failed[0].reason}` : ''}${warning ? ` ${warning}` : ''}`);
}
