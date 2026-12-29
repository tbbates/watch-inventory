import { allRows, getItem, requireEditor } from './collection.ts';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { accuracyFromForm, accuracyWarning, heldStatuses, InputError, rotationRows, safeNext, todayIn, uuid, value } from './model.ts';
import type { AccuracyCheck, Category, Item, Member } from './model.ts';
import { page, rotationPage } from './views.ts';
import type { AccuracyAlert } from './views.ts';

export async function itemWear(db: Database, itemId: string) {
  return ((ensure(await db.from('wear_log').select('worn_on').eq('item_id', itemId).order('worn_on', { ascending: false })) ?? []) as
    { worn_on: string }[]).map((r) => r.worn_on);
}

export async function itemAccuracy(db: Database, itemId: string) {
  return (ensure(await db.from('accuracy_checks').select('*').eq('item_id', itemId)
    .order('checked_on', { ascending: false }).order('created_at', { ascending: false })) ?? []) as AccuracyCheck[];
}

// POST /c/<category>/<item>/wear and .../wear/undo, for today in APP_TIME_ZONE.
export async function itemWearPost(db: Database, member: Member, categoryId: string, itemId: string, action: string, form: FormData) {
  requireEditor(member, categoryId);
  const item = await getItem(db, itemId, categoryId);
  const worn_on = todayIn();
  if (!action) {
    if ((item.status ?? 'owned') !== 'owned') throw new InputError('Only owned items can be marked as worn.');
    ensure(await db.from('wear_log').upsert({ item_id: itemId, worn_on }, { onConflict: 'item_id,worn_on', ignoreDuplicates: true }));
  } else if (action === 'undo') {
    ensure(await db.from('wear_log').delete().eq('item_id', itemId).eq('worn_on', worn_on));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(safeNext(value(form, 'next', 2000)) || `/c/${categoryId}/${itemId}#wear`);
}

const accuracyErrors: Record<string, string> = {
  '42501': 'This category does not track accuracy, or you have read-only access.',
  '23514': 'Check the date and seconds per day.',
};

// POST /c/<category>/<item>/accuracy and .../accuracy/<id>/delete
export async function itemAccuracyPost(db: Database, member: Member, categoryId: string, itemId: string,
  checkId: string, action: string, form: FormData) {
  requireEditor(member, categoryId);
  await getItem(db, itemId, categoryId);
  if (!checkId) {
    const { error } = await db.from('accuracy_checks').insert({ item_id: itemId, ...accuracyFromForm(form) });
    if (error) throw new InputError(accuracyErrors[error.code] ?? 'The check could not be saved. Try again.');
  } else if (uuid(checkId) && action === 'delete') {
    ensure(await db.from('accuracy_checks').delete().eq('id', checkId).eq('item_id', itemId));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/c/${categoryId}/${itemId}#accuracy`);
}

type CheckRow = Pick<AccuracyCheck, 'item_id' | 'seconds_per_day'>;

// Newest checks first, grouped by item.
async function checksByItem(db: Database) {
  const rows = await allRows<CheckRow>(() => db.from('accuracy_checks').select('item_id, seconds_per_day')
    .order('item_id').order('checked_on', { ascending: false }).order('created_at', { ascending: false }));
  const byItem = new Map<string, CheckRow[]>();
  for (const r of rows) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, []);
    byItem.get(r.item_id)!.push(r);
  }
  return byItem;
}

// Held items in accuracy-tracking categories whose last 3 checks run beyond 10 s/day.
export async function accuracyAlerts(db: Database): Promise<AccuracyAlert[]> {
  const averages = new Map([...await checksByItem(db)].flatMap(([id, checks]) => {
    const average = accuracyWarning(checks);
    return average === null ? [] : [[id, average] as const];
  }));
  if (!averages.size) return [];
  const items = (ensure(await db.from('items').select('id, title, category_id, created_at, categories!inner(tracks_accuracy)')
    .in('id', [...averages.keys()]).in('status', heldStatuses).eq('categories.tracks_accuracy', true)) ?? []) as Item[];
  return items.map((item) => ({ item, average: averages.get(item.id)! })).sort((a, b) => a.item.title.localeCompare(b.item.title));
}

// GET /rotation?c=<category>: owned items in the member's own collection, longest unworn first.
export async function rotationGet(db: Database, member: Member, url: URL) {
  const cats = (ensure(await db.from('categories').select('*').eq('owner_id', member.user_id).order('position')) ?? []) as Category[];
  const c = url.searchParams.get('c') ?? '';
  const selected = cats.some((cat) => cat.id === c) ? c : '';
  const [items, wear, checks] = await Promise.all([
    allRows<Item>(() => db.from('items').select('id, title, category_id, created_at').eq('status', 'owned')
      .in('category_id', selected ? [selected] : cats.map((cat) => cat.id)).order('id')),
    allRows<{ item_id: string; worn_on: string }>(() => db.from('wear_log').select('item_id, worn_on').order('item_id').order('worn_on')),
    checksByItem(db),
  ]);
  const tracked = new Set(cats.filter((cat) => cat.tracks_accuracy).map((cat) => cat.id));
  const byItem = new Map<string, string[]>();
  for (const w of wear) {
    if (!byItem.has(w.item_id)) byItem.set(w.item_id, []);
    byItem.get(w.item_id)!.push(w.worn_on);
  }
  const latest = new Map(items.filter((i) => tracked.has(i.category_id) && checks.has(i.id))
    .map((i) => [i.id, Number(checks.get(i.id)![0].seconds_per_day)]));
  return html(page('Rotation', rotationPage(rotationRows(items, byItem, latest, todayIn()), cats, selected, member), member, true));
}
