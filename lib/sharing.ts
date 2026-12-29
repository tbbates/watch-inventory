import { ensure, homeUrl, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { smtpSender } from './mail.ts';
import type { Mail, Send } from './mail.ts';
import { escape as e, grantsFromForm, InputError, uuid, value } from './model.ts';
import type { Category, CategoryRole, Member } from './model.ts';
import { page, sharing } from './views.ts';
import type { Person } from './views.ts';

// The member's own categories: the only ones they can share.
async function ownCategories(db: Database, member: Member) {
  return (ensure(await db.from('categories').select('*').eq('owner_id', member.user_id).order('position')) ?? []) as Category[];
}

// An existing account gets a "shared with you" note; anyone else a sign-up link.
function shareMail(from: string, to: string, origin: string, categories: string[]): Mail {
  const what = categories.join(', ');
  return {
    to, subject: `${from} shared part of a Zeit Safe collection with you`,
    text: `${from} shared ${what} with you on Zeit Safe.\n\nFind it under Shared with me:\n${origin}/\n`,
    html: `<p>${e(from)} shared ${e(what)} with you on Zeit Safe.</p>`
      + `<p>Find it under Shared with me: <a href="${e(origin)}/">${e(origin)}/</a></p>`,
  };
}

function inviteMail(from: string, to: string, link: string, categories: string[]): Mail {
  const what = categories.join(', ');
  return {
    to, subject: 'You are invited to a Zeit Safe collection',
    text: `${from} invited you to their Zeit Safe collection (${what}).\n\n`
      + `Sign up with this email address (${to}) here:\n${link}\n`,
    html: `<p>${e(from)} invited you to their Zeit Safe collection (${e(what)}).</p>`
      + `<p>Sign up with this email address (${e(to)}) here:<br><a href="${e(link)}">${e(link)}</a></p>`,
  };
}

export async function sharingGet(db: Database, member: Member, request: Request, url: URL) {
  const categories = await ownCategories(db, member);
  const ids = categories.map((c) => c.id);
  const [memberGrants, invites, inviteGrants] = await Promise.all([
    db.from('member_categories').select('user_id,category_id,role').in('category_id', ids),
    db.from('collection_invites').select('email').order('email'),
    db.from('invite_categories').select('email,category_id,role'),
  ]);
  const grantsByUser = new Map<string, Record<string, CategoryRole>>();
  for (const g of ensure(memberGrants) ?? []) {
    const map = grantsByUser.get(g.user_id) ?? {};
    map[g.category_id] = g.role as CategoryRole;
    grantsByUser.set(g.user_id, map);
  }
  const grantsByEmail = new Map<string, Record<string, CategoryRole>>();
  for (const g of ensure(inviteGrants) ?? []) {
    const map = grantsByEmail.get(g.email) ?? {};
    map[g.category_id] = g.role as CategoryRole;
    grantsByEmail.set(g.email, map);
  }
  const members = grantsByUser.size
    ? ensure(await db.from('members').select('user_id,email').in('user_id', [...grantsByUser.keys()]).order('email')) : [];
  const people: Person[] = (members as { user_id: string; email: string }[]).map((m) => ({
    user_id: m.user_id, email: m.email, grants: grantsByUser.get(m.user_id) ?? {},
  }));
  const pending: Person[] = (ensure(invites) as { email: string }[]).map((i) => ({
    email: i.email, grants: grantsByEmail.get(i.email) ?? {},
  }));
  return html(page('Sharing', sharing(member, people, pending, categories, `${homeUrl(request)}/accept-invite`,
    url.searchParams.get('message')?.slice(0, 240) || ''), member, true));
}

export async function sharingPost(db: Database, member: Member, parts: string[], form: FormData, origin: string, send?: Send) {
  const [, mode, id, action] = parts;
  const categories = await ownCategories(db, member);
  const ids = categories.map((c) => c.id);

  if (mode === 'invite') {
    const email = value(form, 'email', 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.');
    const grants = grantsFromForm(ids, form);
    if (!grants.length) throw new InputError('Grant access to at least one category.');
    const result = ensure(await db.rpc('share_categories', { p_email: email, p_grants: grants })) as 'granted' | 'invited';
    const names = categories.filter((c) => grants.some((g) => g.category_id === c.id)).map((c) => c.name);
    let message = result === 'granted' ? `Shared with ${email}.` : `Invitation emailed to ${email}.`;
    try {
      await (send ?? smtpSender())(result === 'granted' ? shareMail(member.email, email, origin, names)
        : inviteMail(member.email, email, `${origin}/accept-invite`, names));
    } catch (error) {
      console.error('Invite email failed', error);
      message = 'Invitation created, but the email could not be sent. Share the link below with the recipient.';
    }
    return redirect(`/sharing?${new URLSearchParams({ message })}`);
  }
  if (mode === 'cancel') {
    const email = value(form, 'email', 254).toLowerCase();
    ensure(await db.from('collection_invites').delete().eq('email', email));
    return redirect('/sharing');
  }
  if (mode === 'member' && uuid(id) && id !== member.user_id) {
    if (action === 'revoke') {
      ensure(await db.from('member_categories').delete().eq('user_id', id).in('category_id', ids));
    } else if (action === 'roles') {
      const grants = grantsFromForm(ids, form);
      if (!grants.length) throw new InputError('Grant at least one category, or revoke the member.');
      ensure(await db.from('member_categories').delete().eq('user_id', id).in('category_id', ids));
      ensure(await db.from('member_categories').insert(grants.map((g) => ({ ...g, user_id: id }))));
    } else {
      throw new HttpError(404, 'That action is unavailable.');
    }
    return redirect('/sharing');
  }
  throw new HttpError(404, 'That action is unavailable.');
}
