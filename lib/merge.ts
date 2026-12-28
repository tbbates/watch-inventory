import { getCategory, getFields, getItem, requireEditor } from './collection.ts';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid } from './model.ts';
import type { CategoryField, Item, ItemValue, Member } from './model.ts';
import { mergeComparePage, mergePickPage, page } from './views.ts';

type Side = 'keep' | 'drop';
export type MergePicks = { title?: Side; status?: Side; fields?: Record<string, Side> };
export type MergeCounts = { photos: number; entries: number; attachments: number };

// Radio values name the item whose value wins.
export function picksFromForm(form: FormData, keepId: string, dropId: string, fields: CategoryField[]): MergePicks {
  const side = (key: string): Side | undefined => {
    const value = form.get(`pick:${key}`);
    return value === dropId ? 'drop' : value === keepId ? 'keep' : undefined;
  };
  const picks: MergePicks = {};
  const title = side('title');
  if (title) picks.title = title;
  const status = side('status');
  if (status) picks.status = status;
  picks.fields = {};
  for (const f of fields) {
    const chosen = side(f.id);
    if (chosen) picks.fields[f.id] = chosen;
  }
  return picks;
}

// Labels whose value should come from the duplicate, as get_item shows them, plus "title" and "status".
export function picksFromLabels(labels: string[], fields: CategoryField[]): MergePicks {
  const picks: MergePicks = {};
  const chosen: Record<string, Side> = {};
  for (const label of labels) {
    const name = label.trim().toLowerCase();
    if (name === 'title') picks.title = 'drop';
    else if (name === 'status') picks.status = 'drop';
    else {
      const field = fields.find((f) => f.label.toLowerCase() === name);
      if (!field) throw new InputError(`No detail named "${label.trim()}".`);
      chosen[field.id] = 'drop';
    }
  }
  picks.fields = chosen;
  return picks;
}

async function itemValues(db: Database, itemId: string) {
  return (ensure(await db.from('item_values').select('*').eq('item_id', itemId)) ?? []) as ItemValue[];
}

async function counts(db: Database, itemId: string): Promise<MergeCounts> {
  const count = async (table: string) => {
    const result = await db.from(table).select('id', { count: 'exact', head: true }).eq('item_id', itemId);
    ensure(result);
    return result.count ?? 0;
  };
  const [photos, entries, attachments] = await Promise.all([count('item_photos'), count('journal_entries'), count('attachments')]);
  return { photos, entries, attachments };
}

// GET /c/<category>/<item>/merge, then ?with=<other item> for the compare step.
export async function mergeGet(db: Database, member: Member, categoryId: string, itemId: string, url: URL) {
  requireEditor(member, categoryId);
  const [category, fields, item] = await Promise.all([getCategory(db, categoryId), getFields(db, categoryId), getItem(db, itemId, categoryId)]);
  const otherId = url.searchParams.get('with') ?? '';
  if (!uuid(otherId) || otherId === itemId) {
    const q = (url.searchParams.get('q') ?? '').replace(/[%_,()\\]/g, ' ').trim().slice(0, 100);
    const base = db.from('items').select('id, category_id, title, created_at, status').eq('category_id', categoryId).neq('id', itemId);
    const candidates = (ensure(await (q ? base.ilike('title', `%${q}%`) : base).order('title').limit(50)) ?? []) as Item[];
    return html(page('Merge items', mergePickPage(category, item, candidates, q), member));
  }
  const other = await getItem(db, otherId, categoryId);
  const [values, otherValues, itemCounts, otherCounts] = await Promise.all([
    itemValues(db, itemId), itemValues(db, otherId), counts(db, itemId), counts(db, otherId)]);
  return html(page('Merge items', mergeComparePage(category, fields, [item, values, itemCounts], [other, otherValues, otherCounts]), member));
}

// POST /c/<category>/<item>/merge with keep, with and pick:* fields.
export async function mergePost(db: Database, member: Member, categoryId: string, itemId: string, form: FormData) {
  requireEditor(member, categoryId);
  const otherId = String(form.get('with') ?? '');
  const keepId = String(form.get('keep') ?? '');
  if (!uuid(otherId) || otherId === itemId || (keepId !== itemId && keepId !== otherId)) {
    throw new InputError('Choose the two items and the one to keep.');
  }
  const dropId = keepId === itemId ? otherId : itemId;
  const fields = await getFields(db, categoryId);
  const { error } = await db.rpc('merge_items', { p_keep: keepId, p_drop: dropId, p_picks: picksFromForm(form, keepId, dropId, fields) });
  if (error) {
    console.error('Merge failed', error.code);
    if (error.code === '42501') throw new HttpError(403, 'You have read-only access to this category.');
    if (error.code === '22023') throw new InputError(error.message);
    throw new HttpError(500, 'The items could not be merged. Try again.');
  }
  return redirect(`/c/${categoryId}/${keepId}?${new URLSearchParams({ message: 'Items merged.' })}`);
}
