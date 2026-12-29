import assert from 'node:assert/strict';
import test from 'node:test';
import type { Mail } from '../lib/mail.ts';

// Chainable fake: every call returns itself, awaiting yields the table's result.
function fakeDb(results: Record<string, { data?: unknown }>) {
  const chain = (name: string): unknown => new Proxy({}, {
    get: (_t, key) => key === 'then'
      ? (ok: (v: unknown) => void) => ok({ data: null, error: null, ...results[name] })
      : () => chain(name),
  });
  return { from: (t: string) => chain(t) } as never;
}

const owner = { user_id: 'o', email: 'owner@example.test', role: 'owner', access: {} } as never;
const db = fakeDb({ categories: { data: [{ id: 'A', name: 'Watches <1>' }, { id: 'B', name: 'Rings' }] } });
const inviteForm = () => { const f = new FormData(); f.set('email', 'New@Example.test'); f.set('role_A', 'viewer'); return f; };

test('an invitation emails the recipient, sent from MAIL_FROM', async () => {
  const { sharingPost } = await import('../lib/sharing.ts');
  const sent: Mail[] = [];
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
});

test('a failed send keeps the invitation and says to share the link', async () => {
  const { sharingPost } = await import('../lib/sharing.ts');
  const res = await sharingPost(db, owner, ['sharing', 'invite'], inviteForm(), 'https://zeitsafe.test', async () => { throw new Error('SMTP down'); });
  assert.match(decodeURIComponent(res.headers.get('location')!.replace(/\+/g, ' ')), /email could not be sent\. Share the link/);
});
