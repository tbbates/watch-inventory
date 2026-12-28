import { ensure, HttpError } from './http.ts';
import type { Database } from './http.ts';
import { displayFieldValue, heldStatuses } from './model.ts';
import type { CategoryField, Item, ItemValue } from './model.ts';
import { tagsForItems } from './tags.ts';

export type ProfileItem = { title: string; details: Record<string, string>; tags: string[] };
export type Profile = { category: string; held: ProfileItem[]; wishlist: string[]; dismissed: string[] };

const isHeld = (i: Pick<Item, 'status'>) => heldStatuses.includes(i.status ?? 'owned');

// Only text and select values leave the app; prices and dates stay here.
export function buildProfile(category: string, fields: CategoryField[], items: Item[], values: ItemValue[],
  tags: Map<string, string[]>, dismissed: string[]): Profile {
  const shared = fields.filter((f) => f.field_type === 'text' || f.field_type === 'select');
  const byItem = new Map<string, Map<string, ItemValue>>();
  for (const v of values) {
    if (!byItem.has(v.item_id!)) byItem.set(v.item_id!, new Map());
    byItem.get(v.item_id!)!.set(v.field_id, v);
  }
  const held = items.filter(isHeld).map((i) => ({
    title: i.title,
    details: Object.fromEntries(shared.map((f) => [f.label, displayFieldValue(f, byItem.get(i.id)?.get(f.id))]).filter(([, v]) => v !== '')),
    tags: tags.get(i.id) ?? [],
  }));
  return { category, held, wishlist: items.filter((i) => i.status === 'wishlist').map((i) => i.title), dismissed };
}

// ponytail: first 200 held and wishlist items only; page through them if a category outgrows that.
export async function loadProfile(db: Database, categoryId: string) {
  const [category, fields, items, dismissals] = await Promise.all([
    db.from('categories').select('name').eq('id', categoryId).maybeSingle(),
    db.from('category_fields').select('*').eq('category_id', categoryId).order('position'),
    db.from('items').select('id, title, status').eq('category_id', categoryId)
      .in('status', [...heldStatuses, 'wishlist']).order('created_at').limit(200),
    db.from('suggestion_dismissals').select('name').eq('category_id', categoryId).order('created_at'),
  ]);
  const cat = ensure(category) as { name: string } | null;
  if (!cat) throw new HttpError(404, 'This category could not be found.');
  const rows = (ensure(items) ?? []) as Item[];
  const ids = rows.map((r) => r.id);
  const values = ids.length ? (ensure(await db.from('item_values').select('*').in('item_id', ids)) ?? []) as ItemValue[] : [];
  const tags = new Map([...await tagsForItems(db, ids)].map(([id, list]) => [id, list.map((t) => t.name)]));
  const dismissed = ((ensure(dismissals) ?? []) as { name: string }[]).map((d) => d.name);
  return { profile: buildProfile(cat.name, (ensure(fields) ?? []) as CategoryField[], rows, values, tags, dismissed) };
}

export async function addWishlistItem(db: Database, categoryId: string, title: string, note?: string) {
  const item = ensure(await db.from('items').insert({ category_id: categoryId, title, status: 'wishlist' }).select('id').single()) as { id: string };
  if (note) ensure(await db.from('journal_entries').insert({ item_id: item.id, body: note }));
  return item.id;
}
