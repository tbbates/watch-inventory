import { allRows, getItem, requireEditor } from './collection.ts';
import { ensure, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { heldStatuses, InputError, purchasePrices, uuid, valuationFromForm, valueTotals } from './model.ts';
import type { CategoryField, ItemValue, Member, Price, Valuation } from './model.ts';
import type { CollectionTotals } from './views.ts';

export async function itemValuations(db: Database, itemId: string) {
  return (ensure(await db.from('item_valuations').select('*').eq('item_id', itemId)
    .order('as_of', { ascending: false }).order('created_at', { ascending: false }).order('id')) ?? []) as Valuation[];
}

export const currentPrices = (rows: Pick<Valuation, 'item_id' | 'amount' | 'currency'>[]) =>
  new Map<string, Price>(rows.map((v) => [v.item_id, { amount: Number(v.amount), currency: v.currency }]));

// Value totals per category and overall, from held items the member can see in
// the given categories (all visible ones when none are given).
// ponytail: loads every visible item id, price and current value; fine at personal scale,
// move the sums into SQL if the collection grows to many thousands of items.
export async function collectionTotals(db: Database, categoryIds?: string[]): Promise<CollectionTotals> {
  const [items, fields, current] = await Promise.all([
    allRows<{ id: string; category_id: string }>(() => {
      const q = db.from('items').select('id, category_id').in('status', heldStatuses);
      return (categoryIds ? q.in('category_id', categoryIds) : q).order('id');
    }),
    (() => {
      const q = db.from('category_fields').select('*').eq('field_type', 'money').ilike('label', 'purchase price');
      return categoryIds ? q.in('category_id', categoryIds) : q;
    })(),
    allRows<Valuation>(() => db.from('item_current_valuations').select('item_id, amount, currency').order('item_id')),
  ]);
  const priceFields = (ensure(fields) ?? []) as CategoryField[];
  const values = priceFields.length
    ? await allRows<ItemValue>(() => db.from('item_values').select('item_id, field_id, value_number, value_currency')
      .in('field_id', priceFields.map((f) => f.id)).order('item_id').order('field_id'))
    : [];
  const purchases = purchasePrices(priceFields, values);
  const now = currentPrices(current);
  const byCategory = new Map<string, string[]>();
  for (const item of items) {
    if (!byCategory.has(item.category_id)) byCategory.set(item.category_id, []);
    byCategory.get(item.category_id)!.push(item.id);
  }
  return {
    byCategory: new Map([...byCategory].map(([id, ids]) => [id, valueTotals(ids, purchases, now)])),
    overall: valueTotals(items.map((i) => i.id), purchases, now),
  };
}

const valuationErrors: Record<string, string> = {
  '42501': 'You have read-only access to this item.',
  '23514': 'Check the amount, currency, date and source.',
};

// POST /c/<category>/<item>/valuations and /c/<category>/<item>/valuations/<id>/delete
export async function itemValuationPost(db: Database, member: Member, categoryId: string, itemId: string,
  valuationId: string, action: string, form: FormData) {
  requireEditor(member, categoryId);
  await getItem(db, itemId, categoryId);
  if (!valuationId) {
    const { error } = await db.from('item_valuations').insert({ item_id: itemId, ...valuationFromForm(form) });
    if (error) throw new InputError(valuationErrors[error.code] ?? 'The value could not be saved. Try again.');
  } else if (uuid(valuationId) && action === 'delete') {
    ensure(await db.from('item_valuations').delete().eq('id', valuationId).eq('item_id', itemId));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/c/${categoryId}/${itemId}#value`);
}
