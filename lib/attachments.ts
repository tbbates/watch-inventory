import { getCategory, getItem, requireEditor } from './collection.ts';
import { ensure, HttpError, noCache, redirect } from './http.ts';
import type { Database } from './http.ts';
import { attachmentDisposition, InputError, isImageName, linkFromForm, uuid, value } from './model.ts';
import type { Attachment, Member } from './model.ts';

const maxSize = 20 * 1024 * 1024;
const objectPath = /^[ci]\/[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;
const inlineTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];

export function categoryAttachments(db: Database, categoryId: string) {
  return db.from('attachments').select('*').eq('category_id', categoryId).order('created_at');
}

export function itemAttachments(db: Database, itemId: string) {
  return db.from('attachments').select('*').eq('item_id', itemId).order('created_at');
}

// Remove stored files for attachment rows about to be deleted by cascade.
export async function removeAttachmentFiles(db: Database, rows: { path: string | null }[]) {
  const paths = rows.map((row) => row.path).filter((path): path is string => !!path);
  if (paths.length) ensure(await db.storage.from('attachments').remove(paths));
}

// POST /c/<category>[/<item>]/attachments/(upload|link|<id>/remove)
export async function attachmentPost(db: Database, member: Member, categoryId: string, itemId: string | null,
  action: string, extra: string, form: FormData, url: URL) {
  requireEditor(member, categoryId);
  if (itemId) await getItem(db, itemId, categoryId);
  else await getCategory(db, categoryId);

  const entryId = (action === 'upload' ? url.searchParams.get('entry') : value(form, 'entry', 36)) || null;
  if (entryId) {
    if (!itemId || !uuid(entryId)) throw new HttpError(404, 'This journal entry could not be found.');
    const entry = ensure(await db.from('journal_entries').select('id').eq('id', entryId).eq('item_id', itemId).maybeSingle());
    if (!entry) throw new HttpError(404, 'This journal entry could not be found.');
  }
  const owner = itemId ? { item_id: itemId, entry_id: entryId } : { category_id: categoryId };
  const prefix = itemId ? `i/${itemId}/` : `c/${categoryId}/`;
  const back = itemId ? `/c/${categoryId}/${itemId}#${entryId ? 'journal' : 'attachments'}` : `/c/${categoryId}#attachments`;
  const bucket = db.storage.from('attachments');

  if (action === 'upload') {
    const stage = value(form, 'stage');
    if (stage === 'prepare') {
      const size = Number(value(form, 'size'));
      if (!Number.isInteger(size) || size <= 0 || size > maxSize) throw new InputError('Choose a file up to 20 MB.');
      const path = `${prefix}${crypto.randomUUID()}`;
      const signed = ensure(await bucket.createSignedUploadUrl(path));
      return Response.json({ path, url: signed!.signedUrl }, { headers: noCache });
    }
    if (stage !== 'complete') throw new HttpError(404, 'This upload action is unavailable.');
    const path = value(form, 'path');
    if (!objectPath.test(path) || !path.startsWith(prefix)) throw new InputError('This file does not belong to the selected record.');
    const filename = value(form, 'filename', 255);
    if (!filename) throw new InputError('Choose a named file.');
    if (!ensure(await bucket.info(path))) throw new HttpError(404, 'The file upload could not be found.');
    const result = await db.from('attachments').insert({ ...owner, path, filename });
    if (result.error?.code !== '23505') ensure(result);
    return Response.json({ saved: true }, { headers: noCache });
  }

  if (action === 'link') {
    ensure(await db.from('attachments').insert({ ...owner, ...linkFromForm(form) }));
    return redirect(back);
  }

  if (itemId && uuid(action) && extra === 'cover') {
    const row = ensure(await db.from('attachments').select('id,entry_id,filename').eq('id', action).eq('item_id', itemId)
      .not('entry_id', 'is', null).not('path', 'is', null).maybeSingle()) as Pick<Attachment, 'id' | 'entry_id' | 'filename'> | null;
    if (!row || !isImageName(row.filename)) throw new HttpError(404, 'This image could not be found.');
    ensure(await db.from('attachments').update({ is_cover: false }).eq('entry_id', row.entry_id!).eq('is_cover', true).neq('id', row.id));
    ensure(await db.from('attachments').update({ is_cover: true }).eq('id', row.id));
    return redirect(`/c/${categoryId}/${itemId}#journal`);
  }

  if (uuid(action) && extra === 'remove') {
    const query = db.from('attachments').select('id,path,entry_id').eq('id', action);
    const row = ensure(await (itemId ? query.eq('item_id', itemId) : query.eq('category_id', categoryId)).maybeSingle()) as
      Pick<Attachment, 'id' | 'path' | 'entry_id'> | null;
    if (!row) throw new HttpError(404, 'This file or link could not be found.');
    await removeAttachmentFiles(db, [row]);
    ensure(await db.from('attachments').delete().eq('id', row.id));
    return redirect(itemId ? `/c/${categoryId}/${itemId}#${row.entry_id ? 'journal' : 'attachments'}` : back);
  }
  throw new HttpError(404, 'That action is unavailable.');
}

// GET /files/<id>: a download, except raster images when inline is asked for.
export async function attachmentGet(db: Database, member: Member | null, id: string, inline = false) {
  if (!member) return new Response(null, { status: 404, headers: noCache });
  const row = ensure(await db.from('attachments').select('path,filename').eq('id', id).not('path', 'is', null).maybeSingle()) as
    { path: string; filename: string } | null;
  if (!row) return new Response(null, { status: 404, headers: noCache });
  const { data: file, error } = await db.storage.from('attachments').download(row.path);
  if (error || !file) return new Response(null, { status: 404, headers: noCache });
  const type = file.type?.split(';')[0] || '';
  const show = inline && isImageName(row.filename) && inlineTypes.includes(type);
  return new Response(file.stream(), {
    headers: {
      ...noCache,
      'Content-Type': show ? type : 'application/octet-stream',
      'Content-Disposition': show ? 'inline' : attachmentDisposition(row.filename),
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  });
}
