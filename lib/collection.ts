import { categoryAttachments, itemAttachments, removeAttachmentFiles } from './attachments.ts';
import { ensure, html, HttpError, noCache, redirect } from './http.ts';
import type { Database } from './http.ts';
import { attachmentDisposition, canEdit, canView, displayFieldValue, dueSoon, heldStatuses, InputError, photoPaths, showStatuses, statusFromForm, itemFromForm, tableColumns, todayIn, uuid, value, visibleFields } from './model.ts';
import type { Attachment, Category, CategoryField, Entry, Item, ItemPhoto, ItemValue, Member } from './model.ts';
import { categoryTags, tagsForItems, visibleTags } from './tags.ts';
import { itemParts } from './parts.ts';
import { collectionTotals, itemValuations } from './valuations.ts';
import { serviceRecords } from './service.ts';
import { assistantFor } from './assistant-settings.ts';
import { itemUpdatePrompt, suggestPromptText } from './assistants.ts';
import { accuracyAlerts, itemAccuracy, itemWear } from './wear.ts';
import { askButtons, categoryGrid, itemDetail, itemForm, itemJournal, itemList, liveStamp, page, suggestSection } from './views.ts';
import { columnChoice } from './table-columns.ts';
import { xlsx } from './xlsx.ts';
import type { Cell } from './xlsx.ts';

const PAGE_SIZE = 24;

export async function getCategory(db: Database, id: string) {
  const category = ensure(await db.from('categories').select('*').eq('id', id).maybeSingle()) as Category | null;
  if (!category) throw new HttpError(404, 'This category could not be found.');
  return category;
}

export async function getFields(db: Database, categoryId: string) {
  return (ensure(await db.from('category_fields').select('*').eq('category_id', categoryId).order('position')) ?? []) as CategoryField[];
}

export async function getItem(db: Database, id: string, categoryId: string) {
  const item = ensure(await db.from('items').select('*').eq('id', id).eq('category_id', categoryId).maybeSingle()) as Item | null;
  if (!item) throw new HttpError(404, 'This item could not be found.');
  return item;
}

function getEntries(db: Database, itemId: string) {
  return db.from('journal_entries').select('id,author_email,body,created_at').eq('item_id', itemId).order('created_at', { ascending: false });
}

function getValues(db: Database, itemId: string) {
  return db.from('item_values').select('*').eq('item_id', itemId);
}

export function requireEditor(member: Member, categoryId: string) {
  if (!canEdit(member, categoryId)) throw new HttpError(403, 'You have read-only access to this category.');
}

function requireViewer(member: Member, categoryId: string) {
  if (!canView(member, categoryId)) throw new HttpError(404, 'This category could not be found.');
}

// Reconstruct submitted values (unvalidated) to re-render a form after an input error.
function rawValues(fields: CategoryField[], form: FormData): Map<string, ItemValue> {
  const map = new Map<string, ItemValue>();
  for (const field of fields) {
    const raw = value(form, field.id, 10000);
    if (field.field_type === 'boolean') map.set(field.id, { field_id: field.id, value_bool: form.has(field.id) });
    else if (field.field_type === 'money') map.set(field.id, { field_id: field.id, value_number: raw, value_currency: value(form, `${field.id}_currency`, 3) });
    else if (field.field_type === 'number') map.set(field.id, { field_id: field.id, value_number: raw });
    else if (field.field_type === 'date') map.set(field.id, { field_id: field.id, value_date: raw });
    else map.set(field.id, { field_id: field.id, value_text: raw });
  }
  return map;
}

// GET / for the member's own collection, /shared/<owner> for one shared with them.
export async function chooser(db: Database, member: Member, ownerId = member.user_id) {
  const sharer = ownerId === member.user_id ? undefined : member.sharers?.find((s) => s.user_id === ownerId);
  if (ownerId !== member.user_id && !sharer) throw new HttpError(404, 'Nothing is shared with you from this account.');
  const categories = (ensure(await db.from('categories').select('*').eq('owner_id', ownerId).order('position')) ?? []) as Category[];
  const ids = categories.map((c) => c.id);
  const inView = (row: { category_id: string }) => ids.includes(row.category_id);
  const today = new Date().toISOString().slice(0, 10);
  const ahead = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const [totals, due, alerts] = await Promise.all([
    collectionTotals(db, ids),
    db.from('items').select('id, category_id, title, created_at, next_service_due, warranty_ends')
      .in('category_id', ids).in('status', heldStatuses).or(`next_service_due.lte.${ahead},warranty_ends.lte.${ahead}`),
    accuracyAlerts(db),
  ]);
  return html(page(sharer ? `Shared by ${sharer.email}` : 'My Collection', categoryGrid(member, categories, totals,
    dueSoon((ensure(due) ?? []) as Item[], today), alerts.filter((a) => inView(a.item)), sharer), member));
}

// Items in a category filtered by q= and ordered by sort=, shared by the list and export.
function itemQuery(db: Database, categoryId: string, params: URLSearchParams) {
  const sort = params.get('sort') === 'title' ? 'title' : 'recent';
  const search = (params.get('q') || '').trim().slice(0, 120);
  const tag = params.get('tag') ?? '';
  let query = uuid(tag)
    ? db.from('items').select('*, item_tags!inner(tag_id)', { count: 'exact' }).eq('category_id', categoryId).eq('item_tags.tag_id', tag)
    : db.from('items').select('*', { count: 'exact' }).eq('category_id', categoryId);
  if (search) query = query.ilike('title', `%${search.replace(/[\\%_]/g, '\\$&')}%`);
  const statuses = showStatuses(params);
  if (statuses) query = query.in('status', statuses);
  return query.order(sort === 'title' ? 'title' : 'created_at', { ascending: sort === 'title' }).order('id');
}

// Page through a query past the Data API's per-request row cap.
export async function allRows<T>(build: () => { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> }) {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    const batch = (ensure(await build().range(offset, offset + 999)) ?? []) as T[];
    rows.push(...batch);
    if (batch.length < 1000) return rows;
  }
}

// GET /c/<category>/export: the table view (same search, sort, columns) as .xlsx.
export async function categoryExport(db: Database, member: Member, categoryId: string, params: URLSearchParams) {
  const category = await getCategory(db, categoryId);
  requireViewer(member, categoryId);
  const columns = tableColumns(visibleFields(member, categoryId, await getFields(db, categoryId)), await columnChoice(db, member, categoryId));
  const items = await allRows<Item>(() => itemQuery(db, categoryId, params));
  const values: ItemValue[] = [];
  for (let i = 0; i < items.length; i += 100) {
    const ids = items.slice(i, i + 100).map((item) => item.id);
    values.push(...await allRows<ItemValue>(() => db.from('item_values').select('*').in('item_id', ids).order('item_id').order('field_id')));
  }
  const byItem = new Map<string, Map<string, ItemValue>>();
  for (const v of values) {
    if (!byItem.has(v.item_id!)) byItem.set(v.item_id!, new Map());
    byItem.get(v.item_id!)!.set(v.field_id, v);
  }
  const amount = (raw: string | null | undefined) => (raw == null || raw === '' ? null : Number(raw));
  const header = ['Name', ...columns.flatMap((f) => (f.field_type === 'money' ? [f.label, `${f.label} currency`] : [f.label]))];
  const rows: Cell[][] = items.map((item) => [item.title, ...columns.flatMap((f): Cell[] => {
    const v = byItem.get(item.id)?.get(f.id);
    if (f.field_type === 'money') return [amount(v?.value_number), v?.value_currency];
    if (f.field_type === 'number') return [amount(v?.value_number)];
    if (f.field_type === 'date') return [v?.value_date];
    return [displayFieldValue(f, v)];
  })]);
  return new Response(xlsx(category.name, [header, ...rows]), {
    headers: {
      ...noCache,
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': attachmentDisposition(`${category.name}.xlsx`),
    },
  });
}

export async function categoryList(db: Database, member: Member, categoryId: string, params: URLSearchParams) {
  const category = await getCategory(db, categoryId);
  requireViewer(member, categoryId);
  const fields = visibleFields(member, categoryId, await getFields(db, categoryId));
  const pageNumber = Math.min(1000000, Math.max(1, parseInt(params.get('page') || '', 10) || 1));
  const offset = (pageNumber - 1) * PAGE_SIZE;
  const result = await itemQuery(db, categoryId, params).range(offset, offset + PAGE_SIZE - 1);
  const items = (ensure(result) ?? []) as Item[];
  const ids = items.map((item) => item.id);
  const [values, photos] = ids.length
    ? await Promise.all([
      ensure(await db.from('item_values').select('*').in('item_id', ids)) as ItemValue[],
      ensure(await db.from('item_photos').select('*').in('item_id', ids).order('is_cover', { ascending: false }).order('created_at')) as ItemPhoto[],
    ])
    : [[] as ItemValue[], [] as ItemPhoto[]];
  const [attachments, tags, filterTags, totals, worn, choice] = await Promise.all([
    categoryAttachments(db, categoryId), tagsForItems(db, ids), categoryTags(db, categoryId), collectionTotals(db, [categoryId]),
    ids.length ? db.from('wear_log').select('item_id').in('item_id', ids).eq('worn_on', todayIn()) : null,
    columnChoice(db, member, categoryId),
  ]);
  const wornToday = new Set(((worn ? ensure(worn) : null) ?? [] as { item_id: string }[]).map((w) => w.item_id));
  const panel = canEdit(member, categoryId) ? suggestSection(askButtons(await assistantFor(db, member.user_id), suggestPromptText(category.name))) : '';
  return html(page(category.name, itemList(member, category, fields, items, values, photos, params, result.count ?? 0, pageNumber, PAGE_SIZE,
    (ensure(attachments) ?? []) as Attachment[], tags, filterTags, totals.byCategory.get(categoryId), wornToday, choice) + panel, member));
}

export async function itemGet(db: Database, member: Member, categoryId: string, id: string, mode: string, url: URL) {
  const category = await getCategory(db, categoryId);
  const fields = await getFields(db, categoryId);
  if (id === 'new' || mode === 'edit') {
    requireEditor(member, categoryId);
    if (id === 'new') return html(page(`Add to ${category.name}`, itemForm(category, fields), member));
    const item = await getItem(db, id, categoryId);
    const values = (ensure(await getValues(db, id)) ?? []) as ItemValue[];
    return html(page(`Edit ${item.title}`, itemForm(category, fields, { item, values }, '', url.searchParams.get('message')?.slice(0, 240)), member));
  }
  requireViewer(member, categoryId);
  const item = await getItem(db, id, categoryId);
  const [values, photos, entries, attachments, tags, allTags, valuations, service, wear, accuracy, parts] = await Promise.all([
    getValues(db, id),
    db.from('item_photos').select('*').eq('item_id', id).order('is_cover', { ascending: false }).order('created_at'),
    getEntries(db, id),
    itemAttachments(db, id),
    tagsForItems(db, [id]),
    canEdit(member, categoryId) ? visibleTags(db) : Promise.resolve([]),
    itemValuations(db, id),
    serviceRecords(db, id),
    itemWear(db, id),
    category.tracks_accuracy ? itemAccuracy(db, id) : Promise.resolve([]),
    itemParts(db, member, item),
  ]);
  const itemValues = ensure(values) as ItemValue[];
  const ask = canEdit(member, categoryId)
    ? askButtons(await assistantFor(db, member.user_id), itemUpdatePrompt(category.name, item, fields, itemValues)) : '';
  const body = itemDetail(category, fields, item, itemValues,
    ensure(photos) as ItemPhoto[], ensure(entries) as Entry[], ensure(attachments) as Attachment[], member,
    url.searchParams.get('message')?.slice(0, 240), tags.get(id) ?? [], allTags, valuations, service, wear, accuracy, ask, parts);
  return html(page(item.title, body + liveStamp(body), member));
}

export async function itemPost(db: Database, member: Member, categoryId: string, id: string, action: string, form: FormData, request: Request, entryId?: string) {
  requireEditor(member, categoryId);
  const base = `/c/${categoryId}/${id}`;
  if (id === 'new' || action === 'edit') {
    const category = await getCategory(db, categoryId);
    const fields = await getFields(db, categoryId);
    let parsed;
    try {
      parsed = itemFromForm(fields, form);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      const current = { item: { id: id === 'new' ? '' : id, category_id: categoryId, title: value(form, 'title'), created_at: '' }, values: [...rawValues(fields, form).values()] };
      return html(page(id === 'new' ? `Add to ${category.name}` : 'Edit item', itemForm(category, fields, current, error.message), member), 422);
    }
    if (id === 'new') {
      const item = ensure(await db.from('items').insert({ category_id: categoryId, title: parsed.title }).select('id').single())!;
      if (parsed.values.length) ensure(await db.from('item_values').insert(parsed.values.map((v) => ({ ...v, item_id: item.id }))));
      return redirect(`/c/${categoryId}/${item.id}`);
    }
    await getItem(db, id, categoryId);
    ensure(await db.from('items').update({ title: parsed.title }).eq('id', id));
    ensure(await db.from('item_values').delete().eq('item_id', id));
    if (parsed.values.length) ensure(await db.from('item_values').insert(parsed.values.map((v) => ({ ...v, item_id: id }))));
    return redirect(base);
  }

  const item = await getItem(db, id, categoryId);
  switch (action) {
    case 'status':
      ensure(await db.from('items').update(statusFromForm(form)).eq('id', id));
      return redirect(`${base}#status`);
    case 'journal': {
      const body = value(form, 'body', 12000);
      if (!body) throw new InputError('Write a journal entry before saving.');
      if (entryId) {
        const updated = ensure(await db.from('journal_entries').update({ body }).eq('id', entryId).eq('item_id', id).select('id'));
        if (!updated?.length) throw new HttpError(404, 'This journal entry could not be found.');
      } else ensure(await db.from('journal_entries').insert({ item_id: id, body }));
      if (request.headers.get('HX-Request') === 'true') {
        const [entries, attachments] = await Promise.all([getEntries(db, id), itemAttachments(db, id)]);
        return html(itemJournal(categoryId, item, ensure(entries) as Entry[], ensure(attachments) as Attachment[], member));
      }
      return redirect(`${base}#journal`);
    }
    case 'delete': {
      const photos = ensure(await db.from('item_photos').select('path, thumb_path').eq('item_id', id)) ?? [];
      if (photos.length) ensure(await db.storage.from('watch-photos').remove(photoPaths(photos)));
      await removeAttachmentFiles(db, ensure(await db.from('attachments').select('path').eq('item_id', id)) ?? []);
      ensure(await db.from('items').delete().eq('id', id));
      return redirect(`/c/${categoryId}`);
    }
    default:
      throw new HttpError(404, 'That action is unavailable.');
  }
}
