import { getCategory, getItem } from './collection.ts';
import { ensure, html } from './http.ts';
import type { Database } from './http.ts';
import { dateLabel, heldStatuses, purchasePrices, purchaseTotals, reportDetails, valueTotals } from './model.ts';
import type { Attachment, Category, CategoryField, Item, ItemPhoto, ItemValue, Member, Valuation } from './model.ts';
import { currentPrices } from './valuations.ts';
import { reportPage } from './views.ts';

// .in() lists go in the URL; keep each request short.
async function byItems<T>(ids: string[], load: (chunk: string[]) => PromiseLike<{ data: T[] | null; error: { message: string; code?: string } | null }>) {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...((ensure(await load(ids.slice(i, i + 100))) ?? []) as T[]));
  return out;
}

// GET /report, /c/<category>/report and /c/<category>/<item>/report. RLS decides what is included.
export async function reportGet(db: Database, member: Member, categoryId?: string, itemId?: string) {
  let categories: Category[];
  let items: Item[];
  if (categoryId) {
    categories = [await getCategory(db, categoryId)];
    items = itemId ? [await getItem(db, itemId, categoryId)]
      : (ensure(await db.from('items').select('*').eq('category_id', categoryId).in('status', heldStatuses).order('title')) ?? []) as Item[];
  } else {
    categories = (ensure(await db.from('categories').select('*').order('position')) ?? []) as Category[];
    items = (ensure(await db.from('items').select('*').in('status', heldStatuses).order('title')) ?? []) as Item[];
  }
  const ids = items.map((i) => i.id);
  const [fields, values, photos, documents, current] = await Promise.all([
    db.from('category_fields').select('*').in('category_id', categories.map((c) => c.id)).order('position'),
    byItems<ItemValue>(ids, (chunk) => db.from('item_values').select('*').in('item_id', chunk)),
    byItems<ItemPhoto>(ids, (chunk) => db.from('item_photos').select('*').in('item_id', chunk).order('created_at')),
    byItems<Attachment>(ids, (chunk) => db.from('attachments').select('*').in('item_id', chunk).is('entry_id', null).order('created_at')),
    byItems<Valuation>(ids, (chunk) => db.from('item_current_valuations').select('*').in('item_id', chunk)),
  ]);
  const currentByItem = new Map(current.map((v) => [v.item_id, v]));
  const allFields = (ensure(fields) ?? []) as CategoryField[];
  const byCategory = new Map(categories.map((c) => [c.id, c]));
  const order = new Map(categories.map((c, i) => [c.id, i]));
  const reportItems = items.filter((i) => byCategory.has(i.category_id))
    .sort((a, b) => order.get(a.category_id)! - order.get(b.category_id)! || a.title.localeCompare(b.title))
    .map((item) => ({
      item, category: byCategory.get(item.category_id)!,
      details: reportDetails(allFields.filter((f) => f.category_id === item.category_id), values.filter((v) => v.item_id === item.id),
        currentByItem.get(item.id)),
      photos: photos.filter((p) => p.item_id === item.id),
      documents: documents.filter((d) => d.item_id === item.id),
    }));
  const scope = itemId ? reportItems[0]?.item.title : categoryId ? categories[0].name : 'Collection';
  return html(reportPage({
    title: `Insurance report: ${scope}`, generated: dateLabel(new Date().toISOString()), email: member.email,
    totals: purchaseTotals(allFields, values), items: reportItems,
    values: valueTotals(reportItems.map((r) => r.item.id), purchasePrices(allFields, values), currentPrices(current)),
  }, member, !categoryId && !itemId));
}
