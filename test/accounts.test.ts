import assert from 'node:assert/strict';
import test from 'node:test';

const owner = { user_id: 'o', email: 'o@x.test', role: 'owner', access: {} } as never;
const member = { user_id: 'm', email: 'm@x.test', role: 'member', access: {} } as never;
const bob = '00000000-0000-0000-0000-0000000000b1';

// Records rpc calls and storage removals; rpc answers come from `results`.
function fakeDb(results: Record<string, unknown> = {}) {
  const calls: [string, unknown][] = [];
  const removed: [string, string[]][] = [];
  const db = {
    rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: results[name] ?? null, error: null }; },
    storage: { from: (bucket: string) => ({ remove: async (paths: string[]) => { removed.push([bucket, paths]); return { error: null }; } }) },
  } as never;
  return { db, calls, removed };
}

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

test('only site Owners open Accounts', async () => {
  const { accountsGet, accountsPost } = await import('../lib/accounts.ts');
  await assert.rejects(accountsGet(fakeDb().db, member, new URL('http://x/accounts')), { status: 403 });
  await assert.rejects(accountsPost(fakeDb().db, member, ['accounts', bob, 'disable'], form({})), { status: 403 });
});

test('Accounts lists every account with its actions, never the Owner\'s own', async () => {
  const { accountsGet } = await import('../lib/accounts.ts');
  const { db } = fakeDb({ list_accounts: [
    { user_id: 'o', email: 'o@x.test', role: 'owner', disabled: false, last_sign_in_at: null },
    { user_id: bob, email: '<bob>', role: 'member', disabled: true, last_sign_in_at: '2026-12-01T00:00:00Z' },
  ] });
  const html = await (await accountsGet(db, owner, new URL('http://x/accounts'))).text();
  assert.match(html, new RegExp(`&lt;bob&gt;[\\s\\S]*Disabled[\\s\\S]*${bob}/enable[\\s\\S]*${bob}/owner[\\s\\S]*${bob}/remove`));
  assert.doesNotMatch(html, /accounts\/o\//);
});

test('Account actions call their functions and removal deletes stored files', async () => {
  const { accountsPost } = await import('../lib/accounts.ts');
  const { db, calls, removed } = fakeDb({ remove_account: [
    { bucket: 'watch-photos', path: 'a.jpg' }, { bucket: 'watch-photos', path: 'b.jpg' }, { bucket: 'photo-inbox', path: 'c.jpg' },
  ] });
  for (const action of ['disable', 'enable', 'owner', 'member', 'remove']) {
    const res = await accountsPost(db, owner, ['accounts', bob, action], form({}));
    assert.equal(res.status, 303);
  }
  assert.deepEqual(calls, [
    ['set_account_disabled', { p_user: bob, p_disabled: true }],
    ['set_account_disabled', { p_user: bob, p_disabled: false }],
    ['set_site_role', { p_user: bob, p_role: 'owner' }],
    ['set_site_role', { p_user: bob, p_role: 'member' }],
    ['remove_account', { p_user: bob }],
  ]);
  assert.deepEqual(removed, [['watch-photos', ['a.jpg', 'b.jpg']], ['photo-inbox', ['c.jpg']]]);
  await assert.rejects(accountsPost(db, owner, ['accounts', bob, 'explode'], form({})), { status: 404 });
});
