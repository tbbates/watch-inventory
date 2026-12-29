import { getItem, requireEditor } from './collection.ts';
import { ensure, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, InputError, uuid, value } from './model.ts';
import type { Member } from './model.ts';
import type { ItemParts, PartLink } from './views.ts';

export type LinkedItem = { id: string; title: string; category_id: string; categories: { name: string } | null } | null;

// Rows to links, by category then title; missing (hidden) items dropped.
export function partLinks(rows: LinkedItem[]): PartLink[] {
  return rows.flatMap((r) => (r ? [{ id: r.id, title: r.title, category_id: r.category_id, category: r.categories?.name ?? '' }] : []))
    .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
}

const linked = 'id, title, category_id, categories(name)';

export async function itemParts(db: Database, member: Member, item: { id: string; category_id: string }): Promise<ItemParts> {
  const [parts, usedIn, choices] = await Promise.all([
    db.from('item_parts').select(`item:items!item_parts_part_id_fkey(${linked})`).eq('setup_id', item.id),
    db.from('item_parts').select(`item:items!item_parts_setup_id_fkey(${linked})`).eq('part_id', item.id),
    // Every visible item in one select; needs a search box past ~1000 items.
    canEdit(member, item.category_id) ? db.from('items').select(linked).neq('id', item.id) : Promise.resolve({ data: [], error: null }),
  ]);
  const items = (res: typeof parts) => ((ensure(res) ?? []) as unknown as { item: LinkedItem }[]).map((r) => r.item);
  return { parts: partLinks(items(parts)), usedIn: partLinks(items(usedIn)), choices: partLinks((ensure(choices) ?? []) as unknown as LinkedItem[]) };
}

const partErrors: Record<string, string> = {
  '23514': 'An item cannot be a part of itself.',
  '23503': 'That item could not be found.',
  '42501': 'You can only add items you can see to a setup you can edit.',
};

// POST /c/<category>/<item>/parts and /c/<category>/<item>/parts/<part>/remove
export async function itemPartPost(db: Database, member: Member, categoryId: string, itemId: string,
  partId: string, action: string, form: FormData) {
  requireEditor(member, categoryId);
  await getItem(db, itemId, categoryId);
  if (!partId) {
    const part = value(form, 'part', 36);
    if (!uuid(part)) throw new InputError('Choose an item to add.');
    const { error } = await db.from('item_parts').insert({ setup_id: itemId, part_id: part });
    if (error && error.code !== '23505') throw new InputError(partErrors[error.code] ?? 'The part could not be added. Try again.');
  } else if (uuid(partId) && action === 'remove') {
    ensure(await db.from('item_parts').delete().eq('setup_id', itemId).eq('part_id', partId));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/c/${categoryId}/${itemId}#parts`);
}
