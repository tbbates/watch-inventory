import { timingSafeEqual } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { ensure, homeUrl, noCache } from './http.ts';
import type { Database } from './http.ts';
import { dueText, escape as e } from './model.ts';
import { smtpSender } from './mail.ts';
import type { Send } from './mail.ts';

type Due = {
  item_id: string; category_id: string; title: string; category_name: string; kind: 'service' | 'warranty'; due_on: string; owner_email: string;
};

// Email each owner every service or warranty date in their collection within
// 30 days either side that hasn't been sent yet, then log them so each date
// goes out once. One owner's failed send stops before anything is logged.
export async function sendReminders(db: Database, send: Send, { today, origin }: { today: string; origin: string }) {
  const due = (ensure(await db.rpc('due_reminders', { p_today: today, p_days: 30 })) ?? []) as Due[];
  if (!due.length) return { sent: 0 };
  const byOwner = new Map<string, Due[]>();
  for (const d of due) byOwner.set(d.owner_email, [...(byOwner.get(d.owner_email) ?? []), d]);
  for (const [to, rows] of byOwner) {
    const entries = rows.map((d) => {
      const what = dueText(d.kind, d.due_on, d.due_on < today);
      return { d, what: what[0].toLowerCase() + what.slice(1), link: `${origin}/c/${d.category_id}/${d.item_id}#service` };
    });
    const count = `${rows.length} ${rows.length === 1 ? 'date' : 'dates'}`;
    await send({
      to,
      subject: `Zeit Safe: ${count} coming up`,
      text: `These service and warranty dates are coming up or have passed:\n\n${entries
        .map(({ d, what, link }) => `${d.title}: ${what}\n${link}`).join('\n\n')}\n\nEach date is emailed once.\n`,
      html: `<p>These service and warranty dates are coming up or have passed:</p><ul>${entries
        .map(({ d, what, link }) => `<li><a href="${e(link)}">${e(d.title)}</a> (${e(d.category_name)}): ${e(what)}</li>`).join('')}</ul>
        <p>Each date is emailed once.</p>`,
    });
  }
  ensure(await db.from('reminder_log').upsert(due.map((d) => ({ item_id: d.item_id, kind: d.kind, due_on: d.due_on })),
    { onConflict: 'item_id,kind,due_on', ignoreDuplicates: true }));
  return { sent: due.length };
}

function sameSecret(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

// GET /cron/reminders, called daily by Vercel with Authorization: Bearer $CRON_SECRET.
export async function remindersGet(request: Request) {
  const secret = process.env.CRON_SECRET ?? '';
  if (secret.length < 16 || !sameSecret(request.headers.get('authorization') ?? '', `Bearer ${secret}`)) {
    return new Response('Unauthorized', { status: 401, headers: noCache });
  }
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return Response.json({ error: 'Reminders are not configured.' }, { status: 503, headers: noCache });
  // The secret key bypasses RLS; it is used only here.
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) as unknown as Database;
  const result = await sendReminders(db, (mail) => smtpSender()(mail), { today: new Date().toISOString().slice(0, 10), origin: homeUrl(request) });
  return Response.json(result, { headers: noCache });
}
