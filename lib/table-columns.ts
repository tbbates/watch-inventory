import { ensure, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { canView, columnsFromForm, listKeys, visibleFields } from './model.ts';
import type { CategoryField, ColumnChoice, Member } from './model.ts';

// The member's saved table columns for one category, or null before they choose any.
export async function columnChoice(db: Database, member: Member, categoryId: string) {
  return ensure(await db.from('table_columns').select('field_order, hidden')
    .eq('user_id', member.user_id).eq('category_id', categoryId).maybeSingle()) as ColumnChoice | null;
}

// POST /c/<category>/columns: save the column picker, then return to the same table.
export async function columnsPost(db: Database, member: Member, categoryId: string, form: FormData) {
  if (!canView(member, categoryId)) throw new HttpError(404, 'This category could not be found.');
  const fields = (ensure(await db.from('category_fields').select('*').eq('category_id', categoryId).order('position')) ?? []) as CategoryField[];
  const choice = columnsFromForm(visibleFields(member, categoryId, fields), form);
  ensure(await db.from('table_columns').upsert({ category_id: categoryId, ...choice }, { onConflict: 'user_id,category_id' }));
  const back = new URLSearchParams({ view: 'table' });
  for (const key of [...listKeys, 'page']) {
    const kept = form.get(key);
    if (typeof kept === 'string' && kept) back.set(key, kept.slice(0, 200));
  }
  return redirect(`/c/${categoryId}?${back}`);
}
