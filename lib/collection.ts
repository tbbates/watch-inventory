import { ensure, html, HttpError, redirect, requireOwner } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, InputError, value, watchValues } from './model.ts';
import type { Entry, Member, Photo, Watch } from './model.ts';
import { collection, page, watchDetail, watchForm, watchJournal } from './views.ts';
import type { FilterOptions } from './views.ts';

const PAGE_SIZE = 24;
const facets = ['manufacturer', 'dial_color', 'case_material', 'movement_type', 'lug_width'] as const;
const sortColumns: Record<string, string> = { manufacturer: 'manufacturer', model: 'model', date: 'purchase_date', price: 'purchase_price' };

export async function getWatch(db: Database, id: string) {
  const watch = ensure(await db.from('watches').select('*').eq('id', id).maybeSingle()) as Watch | null;
  if (!watch) throw new HttpError(404, 'This watch could not be found.');
  return watch;
}

async function getOptions(db: Database): Promise<FilterOptions> {
  const data = ensure(await db.from('watches').select('manufacturer,dial_color,case_material,movement_type,lug_width').limit(1000));
  return Object.fromEntries(facets.map((key) => [key, [...new Set((data ?? []).map((row) => row[key])
    .filter((entry) => entry != null && entry !== ''))].sort((a, b) => String(a).localeCompare(String(b), 'en', { numeric: true }))]));
}

function getEntries(db: Database, id: string) {
  return db.from('journal_entries').select('id,author_email,body,created_at').eq('watch_id', id).order('created_at', { ascending: false });
}

export async function browse(db: Database, member: Member, params: URLSearchParams) {
  const pageNumber = Math.min(1000000, Math.max(1, parseInt(params.get('page') || '', 10) || 1));
  const sort = params.get('sort') || '';
  let query = db.from('watches').select('*', { count: 'exact' });
  const search = (params.get('q') || '').trim().slice(0, 120);
  if (search) {
    const pattern = JSON.stringify(`%${search.replace(/[\\%_*]/g, '\\$&')}%`);
    query = query.or(['manufacturer', 'model', 'reference', 'serial_number'].map((field) => `${field}.ilike.${pattern}`).join(','));
  }
  for (const field of facets) {
    const selected = params.get(field)?.slice(0, 160);
    if (selected && (field !== 'lug_width' || /^\d{1,2}(\.\d{1,2})?$/.test(selected))) query = query.eq(field, selected);
  }
  const offset = (pageNumber - 1) * PAGE_SIZE;
  const sortColumn = Object.hasOwn(sortColumns, sort) ? sortColumns[sort] : 'created_at';
  const [result, options] = await Promise.all([
    query.order(sortColumn, { ascending: sort === 'manufacturer' || sort === 'model', nullsFirst: false })
      .order('id').range(offset, offset + PAGE_SIZE - 1),
    getOptions(db),
  ]);
  const watches = (ensure(result) ?? []) as Watch[];
  const photos = watches.length ? ensure(await db.from('watch_photos').select('*')
    .in('watch_id', watches.map((watch) => watch.id)).order('created_at')) as Photo[] : [];
  return html(page('My Collection', collection(member, watches, photos, params, options, result.count ?? 0, pageNumber, PAGE_SIZE), member));
}

export function requireEditor(member: Member) {
  if (!canEdit(member)) throw new HttpError(403, 'You have read-only access to the collection.');
}

export async function watchGet(db: Database, member: Member, id: string, mode: string, url: URL) {
  if (id === 'new' || mode === 'edit') {
    requireEditor(member);
    const [watch, options] = await Promise.all([id === 'new' ? null : getWatch(db, id), getOptions(db)]);
    return html(page(watch ? 'Edit watch' : 'Add a watch', watchForm(watch, options), member));
  }
  const [watch, photos, entries] = await Promise.all([
    getWatch(db, id),
    db.from('watch_photos').select('*').eq('watch_id', id).order('is_cover', { ascending: false }).order('created_at'),
    getEntries(db, id),
  ]);
  return html(page(watch.model, watchDetail(watch, ensure(photos) as Photo[], ensure(entries) as Entry[], member,
    url.searchParams.get('message')?.slice(0, 240)), member));
}

export async function watchPost(db: Database, member: Member, id: string, action: string, form: FormData, request: Request) {
  requireEditor(member);
  const watchPath = `/watches/${id}`;
  if (id === 'new' || action === 'edit') {
    let changes;
    try {
      changes = watchValues(form);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      const entered = Object.fromEntries([...form.entries()].filter(([, entry]) => typeof entry === 'string'));
      const watch = { ...entered, ...(id === 'new' ? {} : { id }) } as Partial<Watch>;
      return html(page(id === 'new' ? 'Add a watch' : 'Edit watch', watchForm(watch, await getOptions(db), error.message), member), 422);
    }
    if (id === 'new') {
      const watch = ensure(await db.from('watches').insert(changes).select('id').single());
      return redirect(`/watches/${watch!.id}`);
    }
    await getWatch(db, id);
    ensure(await db.from('watches').update(changes).eq('id', id));
    return redirect(watchPath);
  }

  const watch = await getWatch(db, id);
  switch (action) {
    case 'journal': {
      const body = value(form, 'body', 12000);
      if (!body) throw new InputError('Write a journal entry before saving.');
      ensure(await db.from('journal_entries').insert({ watch_id: id, body }));
      if (request.headers.get('HX-Request') === 'true') {
        return html(watchJournal(watch, ensure(await getEntries(db, id)) as Entry[], member));
      }
      return redirect(`${watchPath}#journal`);
    }
    case 'delete': {
      requireOwner(member);
      const photos = ensure(await db.from('watch_photos').select('path').eq('watch_id', id)) ?? [];
      if (photos.length) ensure(await db.storage.from('watch-photos').remove(photos.map((photo) => photo.path)));
      ensure(await db.from('watches').delete().eq('id', id));
      return redirect('/');
    }
    default:
      throw new HttpError(404, 'That action is unavailable.');
  }
}
