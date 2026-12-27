import { getItem, requireEditor } from './collection.ts';
import { ensure, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, serviceDatesFromForm, serviceFromForm, uuid } from './model.ts';
import type { Member, ServiceRecord } from './model.ts';

export async function serviceRecords(db: Database, itemId: string) {
  return (ensure(await db.from('service_records').select('*').eq('item_id', itemId)
    .order('serviced_on', { ascending: false }).order('created_at', { ascending: false })) ?? []) as ServiceRecord[];
}

const serviceErrors: Record<string, string> = {
  '42501': 'You have read-only access to this item.',
  '23514': 'Check the date, cost, currency, work done and accuracy.',
};

function saved(error: { code?: string } | null) {
  if (error) throw new InputError(serviceErrors[error.code ?? ''] ?? 'The service record could not be saved. Try again.');
}

// POST /c/<category>/<item>/service, .../service/dates, .../service/<id> and .../service/<id>/delete
export async function itemServicePost(db: Database, member: Member, categoryId: string, itemId: string,
  target: string, action: string, form: FormData) {
  requireEditor(member, categoryId);
  await getItem(db, itemId, categoryId);
  if (!target) {
    saved((await db.from('service_records').insert({ item_id: itemId, ...serviceFromForm(form) })).error);
  } else if (target === 'dates' && !action) {
    ensure(await db.from('items').update(serviceDatesFromForm(form)).eq('id', itemId));
  } else if (uuid(target) && !action) {
    const { data, error } = await db.from('service_records').update(serviceFromForm(form)).eq('id', target).eq('item_id', itemId).select('id');
    saved(error);
    if (!data?.length) throw new HttpError(404, 'This service record could not be found.');
  } else if (uuid(target) && action === 'delete') {
    ensure(await db.from('service_records').delete().eq('id', target).eq('item_id', itemId));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/c/${categoryId}/${itemId}#service`);
}
