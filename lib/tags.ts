import { getItem, requireEditor } from './collection.ts';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid, value } from './model.ts';
import type { Member, Tag } from './model.ts';
import { page, tagIndex, tagPage } from './views.ts';

type TagRow = { item_id: string; tags: Tag | null };

// Tags on each of the given items, sorted by name.
export async function tagsForItems(db: Database, ids: string[]) {
  const byItem = new Map<string, Tag[]>();
  if (!ids.length) return byItem;
  const rows = (ensure(await db.from('item_tags').select('item_id, tags(id, name)').in('item_id', ids)) ?? []) as unknown as TagRow[];
  for (const row of rows) if (row.tags) byItem.set(row.item_id, [...(byItem.get(row.item_id) ?? []), row.tags]);
  for (const tags of byItem.values()) tags.sort((a, b) => a.name.localeCompare(b.name));
  return byItem;
}

// Distinct tags used in a category, for its filter.
export async function categoryTags(db: Database, categoryId: string) {
  const rows = (ensure(await db.from('item_tags').select('tags(id, name), items!inner(category_id)')
    .eq('items.category_id', categoryId)) ?? []) as unknown as { tags: Tag | null }[];
  const unique = new Map(rows.filter((r) => r.tags).map((r) => [r.tags!.id, r.tags!]));
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function visibleTags(db: Database) {
  return (ensure(await db.from('tags').select('id, name').order('name')) ?? []) as Tag[];
}

export function tagNames(form: FormData) {
  return value(form, 'tags', 500).split(',').map((name) => name.trim()).filter(Boolean);
}

const tagErrors: Record<string, string> = {
  '22023': 'Add at most 10 tags at a time, each up to 40 characters.',
  '42501': 'You have read-only access to this item.',
};

// POST /c/<category>/<item>/tags and /c/<category>/<item>/tags/<tag>/remove
export async function itemTagPost(db: Database, member: Member, categoryId: string, itemId: string,
  tagId: string, action: string, form: FormData) {
  requireEditor(member, categoryId);
  await getItem(db, itemId, categoryId);
  if (!tagId) {
    const names = tagNames(form);
    if (!names.length) throw new InputError('Type a tag name.');
    const { error } = await db.rpc('add_item_tags', { p_item_id: itemId, p_names: names });
    if (error) throw new InputError(tagErrors[error.code] ?? 'The tags could not be saved. Try again.');
  } else if (uuid(tagId) && action === 'remove') {
    ensure(await db.from('item_tags').delete().eq('item_id', itemId).eq('tag_id', tagId));
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect(`/c/${categoryId}/${itemId}#tags`);
}

async function getTag(db: Database, id: string) {
  const tag = ensure(await db.from('tags').select('id, name, owner_id').eq('id', id).maybeSingle()) as Tag | null;
  if (!tag) throw new HttpError(404, 'This tag could not be found.');
  return tag;
}

type TaggedItem = { items: { id: string; title: string; category_id: string; categories: { name: string } | null } | null };

// GET /tags and /tags/<id>
export async function tagsGet(db: Database, member: Member, id: string | undefined, url: URL) {
  if (!id) {
    const rows = (ensure(await db.from('tags').select('id, name, item_tags(count)').order('name')) ?? []) as
      unknown as (Tag & { item_tags: { count: number }[] })[];
    return html(page('Tags', tagIndex(rows.map((r) => ({ id: r.id, name: r.name, count: r.item_tags[0]?.count ?? 0 }))), member, true));
  }
  if (!uuid(id)) throw new HttpError(404, 'This tag could not be found.');
  const tag = await getTag(db, id);
  const rows = (ensure(await db.from('item_tags').select('items(id, title, category_id, categories(name))').eq('tag_id', id)) ?? []) as
    unknown as TaggedItem[];
  const items = rows.flatMap((r) => (r.items ? [{ ...r.items, category: r.items.categories?.name ?? '' }] : []))
    .sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
  const others = tag.owner_id === member.user_id
    ? ((ensure(await db.from('tags').select('id, name').eq('owner_id', member.user_id).neq('id', id).order('name')) ?? []) as Tag[]) : [];
  return html(page(tag.name, tagPage(member, tag, items, others, url.searchParams.get('message')?.slice(0, 240) || ''), member, true));
}

// POST /tags/<id>/(rename|merge|delete), the tag's owner only.
export async function tagsPost(db: Database, member: Member, id: string, action: string, form: FormData) {
  if (!uuid(id)) throw new HttpError(404, 'This tag could not be found.');
  if ((await getTag(db, id)).owner_id !== member.user_id) throw new HttpError(403, 'Only the owner of this tag can change it.');
  if (action === 'rename') {
    const name = value(form, 'name', 100).replace(/\s+/g, ' ').trim();
    if (!name || name.length > 40) throw new InputError('Use a tag name of 1 to 40 characters.');
    ensure(await db.from('tags').update({ name }).eq('id', id));
    return redirect(`/tags/${id}`);
  }
  if (action === 'merge') {
    const into = value(form, 'into', 36);
    if (!uuid(into)) throw new InputError('Choose a tag to merge into.');
    ensure(await db.rpc('merge_tags', { p_from: id, p_into: into }));
    return redirect(`/tags/${into}`);
  }
  if (action === 'delete') {
    ensure(await db.from('tags').delete().eq('id', id));
    return redirect('/tags');
  }
  throw new HttpError(404, 'That action is unavailable.');
}
