import { ensure, homeUrl, html, HttpError, redirect, requireOwner } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid, value } from './model.ts';
import type { Member } from './model.ts';
import { page, sharing } from './views.ts';

export async function sharingGet(db: Database, member: Member, request: Request, url: URL) {
  requireOwner(member);
  const [members, invites] = await Promise.all([
    db.from('members').select('user_id,email,role').order('email'),
    db.from('collection_invites').select('email,role').order('email'),
  ]);
  return html(page('Sharing', sharing(member, ensure(members) as Member[], ensure(invites) ?? [],
    `${homeUrl(request)}/accept-invite`, url.searchParams.get('message')?.slice(0, 240) || ''), member));
}

export async function sharingPost(db: Database, member: Member, parts: string[], form: FormData) {
  requireOwner(member);
  const [, mode, id, action] = parts;
  const email = value(form, 'email', 254).toLowerCase();
  const role = value(form, 'role');
  if ((mode === 'invite' || action === 'role') && role !== 'viewer' && role !== 'editor') throw new InputError('Choose viewer or editor access.');
  if (mode === 'invite') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Enter a valid email address.');
    const existing = ensure(await db.from('members').select('user_id').eq('email', email).maybeSingle());
    if (existing) throw new InputError('This email already has collection access. Change the role in Members.');
    ensure(await db.from('collection_invites').upsert({ email, role }));
    return redirect('/sharing?message=Invitation+created.+Share+the+link+with+the+recipient.');
  }
  if (mode === 'cancel') {
    ensure(await db.from('collection_invites').delete().eq('email', email));
  } else if (mode === 'member' && uuid(id) && id !== member.user_id) {
    if (action === 'revoke') ensure(await db.from('members').delete().eq('user_id', id));
    else if (action === 'role') ensure(await db.from('members').update({ role }).eq('user_id', id));
    else throw new HttpError(404, 'That action is unavailable.');
  } else {
    throw new HttpError(404, 'That action is unavailable.');
  }
  return redirect('/sharing');
}
