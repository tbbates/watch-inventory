import { ensure, homeUrl, html, HttpError, redirect, requireOwner } from './http.ts';
import type { Database } from './http.ts';
import { grantsFromForm, InputError, uuid, value } from './model.ts';
import type { Category, Member } from './model.ts';
import { page, sharing } from './views.ts';
import type { Person } from './views.ts';

async function categoryIds(db: Database) {
  const categories = (ensure(await db.from('categories').select('*').order('position')) ?? []) as Category[];
  return categories;
}

export async function sharingGet(db: Database, member: Member, request: Request, url: URL) {
  requireOwner(member);
  const [members, memberGrants, invites, inviteGrants, categories] = await Promise.all([
    db.from('members').select('user_id,email,role').order('email'),
    db.from('member_categories').select('user_id,category_id,role'),
    db.from('collection_invites').select('email').order('email'),
    db.from('invite_categories').select('email,category_id,role'),
    categoryIds(db),
  ]);
  const grantsByUser = new Map<string, Record<string, 'editor' | 'viewer'>>();
  for (const g of ensure(memberGrants) ?? []) {
    const map = grantsByUser.get(g.user_id) ?? {};
    map[g.category_id] = g.role as 'editor' | 'viewer';
    grantsByUser.set(g.user_id, map);
  }
  const grantsByEmail = new Map<string, Record<string, 'editor' | 'viewer'>>();
  for (const g of ensure(inviteGrants) ?? []) {
    const map = grantsByEmail.get(g.email) ?? {};
    map[g.category_id] = g.role as 'editor' | 'viewer';
    grantsByEmail.set(g.email, map);
  }
  const people: Person[] = (ensure(members) as { user_id: string; email: string }[]).map((m) => ({
    user_id: m.user_id, email: m.email, grants: grantsByUser.get(m.user_id) ?? {},
  }));
  const pending: Person[] = (ensure(invites) as { email: string }[]).map((i) => ({
    email: i.email, grants: grantsByEmail.get(i.email) ?? {},
  }));
  return html(page('Sharing', sharing(member, people, pending, categories, `${homeUrl(request)}/accept-invite`,
    url.searchParams.get('message')?.slice(0, 240) || ''), member, true));
}

export async function sharingPost(db: Database, member: Member, parts: string[], form: FormData) {
  requireOwner(member);
  const [, mode, id, action] = parts;
  const categories = await categoryIds(db);
  const ids = categories.map((c) => c.id);

  if (mode === 'invite') {
    const email = value(form, 'email', 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.');
    const grants = grantsFromForm(ids, form);
    if (!grants.length) throw new InputError('Grant access to at least one category.');
    const existing = ensure(await db.from('members').select('user_id').eq('email', email).maybeSingle());
    if (existing) throw new InputError('This email already has collection access. Change it in Members.');
    ensure(await db.from('collection_invites').upsert({ email }));
    ensure(await db.from('invite_categories').delete().eq('email', email));
    ensure(await db.from('invite_categories').insert(grants.map((g) => ({ ...g, email }))));
    return redirect('/sharing?message=Invitation+created.+Share+the+link+with+the+recipient.');
  }
  if (mode === 'cancel') {
    const email = value(form, 'email', 254).toLowerCase();
    ensure(await db.from('collection_invites').delete().eq('email', email));
    return redirect('/sharing');
  }
  if (mode === 'member' && uuid(id) && id !== member.user_id) {
    if (action === 'revoke') {
      ensure(await db.from('members').delete().eq('user_id', id));
    } else if (action === 'roles') {
      const grants = grantsFromForm(ids, form);
      if (!grants.length) throw new InputError('Grant at least one category, or revoke the member.');
      ensure(await db.from('member_categories').delete().eq('user_id', id));
      ensure(await db.from('member_categories').insert(grants.map((g) => ({ ...g, user_id: id }))));
    } else {
      throw new HttpError(404, 'That action is unavailable.');
    }
    return redirect('/sharing');
  }
  throw new HttpError(404, 'That action is unavailable.');
}
