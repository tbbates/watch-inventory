import assert from 'node:assert/strict';
import test from 'node:test';
import type { Mail } from '../lib/mail.ts';
// Test owner of every category.
const allOwned = new Proxy({}, { get: () => 'owner' }) as any;

// Chainable fake: every call returns itself, awaiting yields the table's result.
function fakeDb(results: Record<string, { data?: unknown }>, rpcs: unknown[] = []) {
  const chain = (name: string): unknown => new Proxy({}, {
    get: (_t, key) => key === 'then'
      ? (ok: (v: unknown) => void) => ok({ data: null, error: null, ...results[name] })
      : () => chain(name),
  });
  return {
    from: (t: string) => chain(t),
    rpc: (n: string, args: unknown) => { rpcs.push([n, args]); return chain(n); },
  } as never;
}

const owner = { user_id: 'o', email: 'owner@example.test', role: 'owner', access: allOwned } as never;
const cats = { data: [{ id: 'A', name: 'Watches <1>' }, { id: 'B', name: 'Rings' }] };
const db = fakeDb({ categories: cats, share_categories: { data: 'invited' } });
const inviteForm = () => { const f = new FormData(); f.set('email', 'New@Example.test'); f.set('role_A', 'viewer'); return f; };

test('an invitation emails the recipient, sent from MAIL_FROM', async () => {
  const { sharingPost } = await import('../lib/sharing.ts');
  const sent: Mail[] = [];
  const rpcs: unknown[] = [];
  const db = fakeDb({ categories: cats, share_categories: { data: 'invited' } }, rpcs);
  const res = await sharingPost(db, owner, ['sharing', 'invite'], inviteForm(), 'https://zeitsafe.test', async (m) => { sent.push(m); });
  assert.match(res.headers.get('location')!, /message=Invitation\+emailed\+to\+new%40example\.test/);
  assert.equal(sent.length, 1);
  assert.ok(!('from' in sent[0]), 'no sender override; smtpSender uses MAIL_FROM');
  assert.equal(sent[0].to, 'new@example.test');
  assert.match(sent[0].text, /owner@example\.test invited you/);
  assert.match(sent[0].text, /https:\/\/zeitsafe\.test\/accept-invite/);
  assert.match(sent[0].text, /new@example\.test/);
  assert.match(sent[0].html, /Watches &lt;1&gt;/);
  assert.doesNotMatch(sent[0].text, /Rings/);
  assert.deepEqual(rpcs, [['share_categories', { p_email: 'new@example.test', p_grants: [{ category_id: 'A', role: 'viewer' }] }]]);
});

test('sharing with an existing account says so, with no sign-up link', async () => {
  const { sharingPost } = await import('../lib/sharing.ts');
  const sent: Mail[] = [];
  const db = fakeDb({ categories: cats, share_categories: { data: 'granted' } });
  const res = await sharingPost(db, owner, ['sharing', 'invite'], inviteForm(), 'https://zeitsafe.test', async (m) => { sent.push(m); });
  assert.match(res.headers.get('location')!, /message=Shared\+with\+new%40example\.test/);
  assert.match(sent[0].subject, /shared/i);
  assert.match(sent[0].text, /owner@example\.test shared Watches <1> with you/);
  assert.match(sent[0].text, /https:\/\/zeitsafe\.test\/\n/);
  assert.doesNotMatch(sent[0].text, /accept-invite|Sign up/);
});

test('a failed send keeps the invitation and says to share the link', async () => {
  const { sharingPost } = await import('../lib/sharing.ts');
  const res = await sharingPost(db, owner, ['sharing', 'invite'], inviteForm(), 'https://zeitsafe.test', async () => { throw new Error('SMTP down'); });
  assert.match(decodeURIComponent(res.headers.get('location')!.replace(/\+/g, ' ')), /email could not be sent\. Share the link/);
});
