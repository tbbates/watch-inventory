import { ensure, html, HttpError, redirect, requireSiteOwner } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid, value } from './model.ts';
import type { Category, Item, Member, Post } from './model.ts';
import { blogAdmin, blogForm, blogIndex, blogPost, page } from './views.ts';

const publicFields = 'id,slug,title,body,published_at,discussion_enabled,image_path';

export async function publicPost(db: Database, key: string, field: 'id' | 'slug') {
  return ensure(await db.from('published_blog_posts').select(publicFields)
    .not('published_at', 'is', null).lte('published_at', new Date().toISOString()).eq(field, key).maybeSingle()) as Post | null;
}

async function itemChoices(db: Database) {
  const [items, categories] = await Promise.all([
    db.from('items').select('id,title,category_id').order('title'),
    db.from('categories').select('id,name'),
  ]);
  const names = new Map((ensure(categories) as Pick<Category, 'id' | 'name'>[]).map((c) => [c.id, c.name]));
  return (ensure(items) as Pick<Item, 'id' | 'title' | 'category_id'>[]).map((item) => ({
    id: item.id, label: `${names.get(item.category_id) ?? 'Item'}: ${item.title}`,
  }));
}

export async function blogGet(db: Database, member: Member | null, parts: string[]) {
  const [, mode, id, action] = parts;
  if (mode !== 'manage') {
    if (mode) {
      const post = await publicPost(db, mode, 'slug');
      if (!post) throw new HttpError(404, 'This post could not be found.');
      return html(page(post.title, blogPost(post), member));
    }
    const posts = ensure(await db.from('published_blog_posts').select(publicFields).not('published_at', 'is', null)
      .lte('published_at', new Date().toISOString()).order('published_at', { ascending: false }));
    return html(page('Blog', blogIndex(posts as Post[], member), member));
  }

  if (!member) throw new HttpError(401, 'Sign in as the collection owner.');
  requireSiteOwner(member);
  if (!id) {
    const posts = ensure(await db.from('blog_posts').select('*').order('published_at', { ascending: false }));
    return html(page('Manage posts', blogAdmin(posts as Post[]), member));
  }
  if (id !== 'new' && !uuid(id)) throw new HttpError(404, 'This post could not be found.');
  const post = id === 'new' ? undefined : await ownerPost(db, id);
  if (action === 'preview' && post) return html(page('Preview', blogPost(post, true), member));
  return html(page(post ? 'Edit post' : 'New post', blogForm(post, await itemChoices(db)), member));
}

export async function ownerPost(db: Database, id: string) {
  const post = ensure(await db.from('blog_posts').select('*').eq('id', id).maybeSingle()) as Post | null;
  if (!post) throw new HttpError(404, 'This post could not be found.');
  return post;
}

export async function blogSave(db: Database, member: Member, id: string, action: string, form: FormData) {
  requireSiteOwner(member);
  const prior = id === 'new' ? null : await ownerPost(db, id);
  if (action === 'remove-image' && prior) {
    ensure(await db.from('blog_posts').update({ image_path: null }).eq('id', prior.id));
    if (prior.image_path) ensure(await db.storage.from('blog-photos').remove([prior.image_path]));
    return redirect(`/blog/manage/${prior.id}`);
  }

  const title = value(form, 'title');
  const body = value(form, 'body', 100000);
  const slug = value(form, 'slug', 120) || title.normalize('NFKD').toLowerCase()
    .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 120).replace(/^-|-$/g, '');
  const itemId = value(form, 'item_id');
  if (!title || !body || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug === 'manage') {
    throw new InputError('Enter a title, post text, and a valid URL slug. The slug “manage” is reserved.');
  }
  if (itemId && !uuid(itemId)) throw new InputError('Choose a valid associated item.');
  const intent = value(form, 'intent');
  const published = intent === 'publish' ? (prior?.published_at || new Date().toISOString())
    : intent === 'unpublish' ? null : prior?.published_at ?? null;
  const changes = {
    title, body, slug, item_id: itemId || null,
    discussion_enabled: form.has('discussion_enabled'), published_at: published,
  };
  const result = prior ? await db.from('blog_posts').update(changes).eq('id', prior.id).select('id').single()
    : await db.from('blog_posts').insert(changes).select('id').single();
  return redirect(`/blog/manage/${ensure(result)!.id}`);
}
