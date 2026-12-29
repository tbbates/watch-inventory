import assert from 'node:assert/strict';
import test from 'node:test';

const row = (title: string, kind: string, due_on: string, owner_email = 'owner@example.test') =>
  ({ item_id: `id-${title}`, category_id: 'A', title, category_name: 'Watches', kind, due_on, owner_email });

// Just enough of the Supabase client for the reminder job.
function fakeDb(due: unknown[], owner: string | null = 'owner@example.test') {
  const logged: unknown[] = [];
  const db = {
    rpc: async (name: string, args: Record<string, unknown>) => {
      assert.equal(name, 'due_reminders');
      assert.deepEqual(args, { p_today: '2026-12-27', p_days: 30 });
      return { data: due, error: null };
    },
    from(table: string) {
      if (table === 'members') {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: owner ? { email: owner } : null, error: null }) };
        return q;
      }
      assert.equal(table, 'reminder_log');
      return { upsert: async (rows: unknown[]) => { logged.push(...rows); return { error: null }; } };
    },
  };
  return { db: db as never, logged };
}

const options = { today: '2026-12-27', origin: 'https://zeitsafe.test' };

test('one email to the owner lists each due date, then logs them', async () => {
  const { sendReminders } = await import('../lib/reminders.ts');
  const { db, logged } = fakeDb([row('Sub <1>', 'service', '2026-12-10'), row('Tank', 'warranty', '2027-01-20')]);
  const sent: { to: string; subject: string; text: string; html: string }[] = [];
  const result = await sendReminders(db, async (mail) => { sent.push(mail); }, options);
  assert.deepEqual(result, { sent: 2 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@example.test');
  assert.equal(sent[0].subject, 'Zeit Safe: 2 dates coming up');
  assert.match(sent[0].text, /Sub <1>: service overdue since Dec 10, 2026\nhttps:\/\/zeitsafe\.test\/c\/A\/id-Sub <1>#service/);
  assert.match(sent[0].text, /Tank: warranty ends Jan 20, 2027/);
  assert.match(sent[0].html, /Sub &lt;1&gt;/);
  assert.deepEqual(logged, [
    { item_id: 'id-Sub <1>', kind: 'service', due_on: '2026-12-10' },
    { item_id: 'id-Tank', kind: 'warranty', due_on: '2027-01-20' },
  ]);
});

test('each owner gets one email with only their own dates', async () => {
  const { sendReminders } = await import('../lib/reminders.ts');
  const { db, logged } = fakeDb([row('Sub', 'service', '2026-12-10', 'ann@x.test'), row('Tank', 'warranty', '2027-01-20', 'bob@x.test')]);
  const sent: { to: string; text: string }[] = [];
  assert.deepEqual(await sendReminders(db, async (mail) => { sent.push(mail); }, options), { sent: 2 });
  assert.deepEqual(sent.map((m) => m.to), ['ann@x.test', 'bob@x.test']);
  assert.match(sent[0].text, /Sub/);
  assert.doesNotMatch(sent[0].text, /Tank/);
  assert.equal(logged.length, 2);
});

test('nothing due sends nothing; a failed send logs nothing', async () => {
  const { sendReminders } = await import('../lib/reminders.ts');
  const empty = fakeDb([]);
  assert.deepEqual(await sendReminders(empty.db, async () => { throw new Error('no send'); }, options), { sent: 0 });
  const failing = fakeDb([row('Tank', 'service', '2027-01-01')]);
  await assert.rejects(sendReminders(failing.db, async () => { throw new Error('SMTP down'); }, options));
  assert.deepEqual(failing.logged, []);
});

test('the cron route needs the bearer secret', async () => {
  const { remindersGet } = await import('../lib/reminders.ts');
  process.env.CRON_SECRET = 'a-long-test-secret-value';
  const call = (auth?: string) => remindersGet(new Request('https://zeitsafe.test/cron/reminders', auth ? { headers: { authorization: auth } } : {}));
  assert.equal((await call()).status, 401);
  assert.equal((await call('Bearer wrong')).status, 401);
  delete process.env.CRON_SECRET;
  assert.equal((await call('Bearer ')).status, 401);
});
