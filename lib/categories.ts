import { removeAttachmentFiles } from './attachments.ts';
import { ensure, html, HttpError, redirect, requireCategoryOwner } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid, value } from './model.ts';
import type { Category, CategoryField, FieldType, Member } from './model.ts';
import { categoryEditor, categoryManage, page } from './views.ts';

const fieldTypes: FieldType[] = ['text', 'number', 'date', 'money', 'boolean', 'select'];

async function getCategory(db: Database, id: string) {
  const category = ensure(await db.from('categories').select('*').eq('id', id).maybeSingle()) as Category | null;
  if (!category) throw new HttpError(404, 'This category could not be found.');
  return category;
}

async function getFields(db: Database, categoryId: string) {
  return (ensure(await db.from('category_fields').select('*').eq('category_id', categoryId).order('position')) ?? []) as CategoryField[];
}

export async function categoriesGet(db: Database, member: Member, parts: string[], url: URL) {
  const [, id] = parts;
  if (!id) {
    const categories = (ensure(await db.from('categories').select('*').eq('owner_id', member.user_id).order('position')) ?? []) as Category[];
    return html(page('Manage categories', categoryManage(categories), member));
  }
  if (id === 'new') return html(page('New category', categoryEditor(), member));
  if (!uuid(id)) throw new HttpError(404, 'This category could not be found.');
  requireCategoryOwner(member, id);
  const [category, fields] = await Promise.all([getCategory(db, id), getFields(db, id)]);
  return html(page(`Edit ${category.name}`, categoryEditor(category, fields, url.searchParams.get('message')?.slice(0, 240) || ''), member));
}

export async function categoriesPost(db: Database, member: Member, parts: string[], form: FormData) {
  const [, id, action, fieldId, fieldAction] = parts;

  if (id === 'new') {
    const name = value(form, 'name', 80);
    if (!name) throw new InputError('Enter a category name.');
    const max = ensure(await db.from('categories').select('position').eq('owner_id', member.user_id)
      .order('position', { ascending: false }).limit(1).maybeSingle());
    const created = ensure(await db.from('categories').insert({ name, position: (max?.position ?? -1) + 1 }).select('id').single())!;
    return redirect(`/categories/${created.id}?message=Category+created.+Add+its+fields.`);
  }
  if (!uuid(id)) throw new HttpError(404, 'This category could not be found.');
  requireCategoryOwner(member, id);
  const category = await getCategory(db, id);

  if (!action) {
    const name = value(form, 'name', 80);
    if (!name) throw new InputError('Enter a category name.');
    ensure(await db.from('categories').update({ name, hide_name: form.has('hide_name'), icon_title: value(form, 'icon_title', 120) || null,
      tracks_accuracy: form.has('tracks_accuracy'), today_action: value(form, 'today_action', 60) || null }).eq('id', id));
    return redirect(`/categories/${id}?message=Saved.`);
  }
  if (action === 'remove-icon') {
    if (category.icon_path) {
      ensure(await db.from('categories').update({ icon_path: null }).eq('id', id));
      const cleanup = await db.storage.from('category-icons').remove([category.icon_path]);
      if (cleanup.error) console.error('Could not remove the category icon file.');
    }
    return redirect(`/categories/${id}?message=Icon+removed.`);
  }
  if (action === 'delete') {
    const items = (ensure(await db.from('items').select('id').eq('category_id', id)) ?? []).map((item) => item.id);
    const files = ensure(await db.from('attachments').select('path').not('path', 'is', null)
      .or(`category_id.eq.${id}${items.length ? `,item_id.in.(${items.join(',')})` : ''}`)) ?? [];
    await removeAttachmentFiles(db, files);
    ensure(await db.from('categories').delete().eq('id', id));
    return redirect('/categories');
  }
  if (action === 'fields' && !fieldId) {
    const label = value(form, 'label', 80);
    const type = value(form, 'field_type', 10) as FieldType;
    if (!label) throw new InputError('Enter a field label.');
    if (!fieldTypes.includes(type)) throw new InputError('Choose a valid field type.');
    let options: string[] | null = null;
    if (type === 'select') {
      options = value(form, 'options', 500).split(',').map((o) => o.trim()).filter(Boolean);
      if (!options.length) throw new InputError('List at least one option for a dropdown field.');
    }
    const max = ensure(await db.from('category_fields').select('position').eq('category_id', id)
      .order('position', { ascending: false }).limit(1).maybeSingle());
    ensure(await db.from('category_fields').insert({
      category_id: id, label, field_type: type, options, required: form.has('required'), position: (max?.position ?? -1) + 1,
    }));
    return redirect(`/categories/${id}?message=Field+added.`);
  }
  if (action === 'fields' && uuid(fieldId) && fieldAction === 'delete') {
    ensure(await db.from('category_fields').delete().eq('id', fieldId).eq('category_id', id));
    return redirect(`/categories/${id}?message=Field+removed.`);
  }
  throw new HttpError(404, 'That action is unavailable.');
}
