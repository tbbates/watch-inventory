import { ensure, html, HttpError, redirect, requireSiteOwner } from './http.ts';
import type { Database } from './http.ts';
import { uuid } from './model.ts';
import type { Member } from './model.ts';
import { accountsPage, page } from './views.ts';
import type { Account } from './views.ts';

// GET /accounts: every account, for site Owners. No collections or items.
export async function accountsGet(db: Database, member: Member, url: URL) {
  requireSiteOwner(member);
  const accounts = (ensure(await db.rpc('list_accounts')) ?? []) as Account[];
  return html(page('Accounts', accountsPage(member, accounts, url.searchParams.get('message')?.slice(0, 240) || ''), member));
}

const accountErrors: Record<string, string> = {
  '22023': 'That would leave the site without an Owner, or change your own account.',
  'P0002': 'That account no longer exists.',
};

// POST /accounts/<user>/(disable|enable|owner|member|remove)
export async function accountsPost(db: Database, member: Member, parts: string[], _form: FormData) {
  requireSiteOwner(member);
  const [, user, action] = parts;
  const calls: Record<string, [string, Record<string, unknown>]> = {
    disable: ['set_account_disabled', { p_user: user, p_disabled: true }],
    enable: ['set_account_disabled', { p_user: user, p_disabled: false }],
    owner: ['set_site_role', { p_user: user, p_role: 'owner' }],
    member: ['set_site_role', { p_user: user, p_role: 'member' }],
    remove: ['remove_account', { p_user: user }],
  };
  if (!uuid(user ?? '') || !Object.hasOwn(calls, action)) throw new HttpError(404, 'That action is unavailable.');
  const { data, error } = await db.rpc(...calls[action]);
  if (error) return redirect(`/accounts?message=${encodeURIComponent(accountErrors[error.code] ?? 'That change failed. Try again.')}`);
  if (action === 'remove') {
    const byBucket = new Map<string, string[]>();
    for (const f of (data ?? []) as { bucket: string; path: string }[]) byBucket.set(f.bucket, [...(byBucket.get(f.bucket) ?? []), f.path]);
    for (const [bucket, paths] of byBucket) {
      const { error: cleanup } = await db.storage.from(bucket).remove(paths);
      if (cleanup) console.error('Could not remove files of a removed account.', bucket);
    }
  }
  return redirect(`/accounts?message=${encodeURIComponent(action === 'remove' ? 'Account removed.' : 'Saved.')}`);
}
