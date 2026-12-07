import { ensure, html, HttpError, redirect, requireOwner } from './http.ts';
import type { Database } from './http.ts';
import { discordId, InputError, uuid, value } from './model.ts';
import type { Member, Post, Watch } from './model.ts';
import { blogAdmin, blogForm, blogIndex, blogPost, page } from './views.ts';

const publicFields = 'id,slug,title,body,published_at,discussion_enabled,discord_channel_id,image_path';

export async function publicPost(db: Database, key: string, field: 'id' | 'slug') {
  return ensure(await db.from('published_blog_posts').select(publicFields)
    .not('published_at', 'is', null).lte('published_at', new Date().toISOString()).eq(field, key).maybeSingle()) as Post | null;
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
  requireOwner(member);
  if (!id) {
    const posts = ensure(await db.from('blog_posts').select('*').order('published_at', { ascending: false }));
    return html(page('Manage posts', blogAdmin(posts as Post[]), member));
  }
  if (id !== 'new' && !uuid(id)) throw new HttpError(404, 'This post could not be found.');
  const post = id === 'new' ? undefined : await ownerPost(db, id);
  if (action === 'preview' && post) return html(page('Preview', blogPost(post, true), member));
  const watches = ensure(await db.from('watches').select('id,manufacturer,model').order('manufacturer')) as Pick<Watch, 'id' | 'manufacturer' | 'model'>[];
  return html(page(post ? 'Edit post' : 'New post', blogForm(post, watches), member));
}

export async function ownerPost(db: Database, id: string) {
  const post = ensure(await db.from('blog_posts').select('*').eq('id', id).maybeSingle()) as Post | null;
  if (!post) throw new HttpError(404, 'This post could not be found.');
  return post;
}

export async function blogSave(db: Database, member: Member, id: string, action: string, form: FormData) {
  requireOwner(member);
  const prior = id === 'new' ? null : await ownerPost(db, id);
  if (action === 'remove-image' && prior) {
    ensure(await db.from('blog_posts').update({ image_path: null }).eq('id', prior.id));
    if (prior.image_path) ensure(await db.storage.from('blog-photos').remove([prior.image_path]));
    return redirect(`/blog/manage/${prior.id}`);
  }

  const title = value(form, 'title');
  const body = value(form, 'body', 100000);
  const slug = value(form, 'slug', 120) || title.normalize('NFKD').toLowerCase()
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').slice(0, 120).replace(/^-|-$/g, '');
  const watchId = value(form, 'watch_id');
  const discordChannel = value(form, 'discord_channel_id');
  if (!title || !body || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug === 'manage') {
    throw new InputError('Enter a title, post text, and a valid URL slug. The slug “manage” is reserved.');
  }
  if ((watchId && !uuid(watchId)) || (discordChannel && !discordId(discordChannel))) throw new InputError('Check the associated watch and Discord channel ID.');
  const intent = value(form, 'intent');
  const published = intent === 'publish' ? (prior?.published_at || new Date().toISOString())
    : intent === 'unpublish' ? null : prior?.published_at ?? null;
  const changes = {
    title, body, slug, watch_id: watchId || null, discord_channel_id: discordChannel || null,
    discussion_enabled: form.has('discussion_enabled'), published_at: published,
  };
  const result = prior ? await db.from('blog_posts').update(changes).eq('id', prior.id).select('id').single()
    : await db.from('blog_posts').insert(changes).select('id').single();
  return redirect(`/blog/manage/${ensure(result)!.id}`);
}
