# Merge Items Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge a duplicate item into another item in the same category, from the item page or a Claude chat, choosing per field which value to keep.

**Architecture:** One `security definer` SQL function, `public.merge_items(p_keep, p_drop, p_picks)`, does the whole merge in a transaction and deletes the duplicate. `attachment_object_category` falls back to the attachments row so moved attachment files stay readable. `lib/merge.ts` holds the pure pick helpers and the `/c/{cat}/{item}/merge` handlers; views render a pick page and a compare page. The connector gets a `merge_items` tool.

**Tech Stack:** Next.js 16 route handler, htmx 2 pages, Supabase Postgres/RLS, zod 4, `@modelcontextprotocol/server`, `node --test`, pgTAP-style SQL tests.

**Spec:** `docs/superpowers/specs/2026-12-28-merge-items-design.md`.

## Global Constraints

- Never run `git commit`, `git add`, `git stash` or `git push`. Each task ends by proposing a commit message. The user commits.
- Supabase CLI: prefix with `DOCKER_HOST=unix:///var/folders/gc/rxmbjjsj6714psytcrsgg0j40000gn/T/podman/podman-machine-default-api.sock` and use `/opt/homebrew/bin/supabase`. The stack is running; `db reset`, `migration up` and `test db` are fine; never start or stop it. If `test db` fails with "Sign-up is by invitation only", run `db reset` first.
- Migration is additive: `20261228060000_merge_items.sql`. Never edit earlier migrations.
- Both items must be in the same category; the caller must be able to edit it (`can_edit`). Errors: `42501` for no edit access, `22023` with a readable message for everything else.
- Picks: `{"title": "keep"|"drop", "status": "keep"|"drop", "fields": {"<field_id>": "keep"|"drop"}}`. A field with no pick keeps the kept item's value and is filled from the duplicate only when empty. `"drop"` takes the duplicate's value, even when it is empty.
- User-facing text says "item", never "watch". No new CSS. No network calls in tests. No mocking frameworks. Comments short, English, no AI fingerprints.
- Never read `.env.local`.

---

## File Structure

- Create `supabase/migrations/20261228060000_merge_items.sql`, `supabase/tests/merge.test.sql`.
- Create `lib/merge.ts`, `test/merge.test.ts`.
- Modify `lib/views.ts` (pick and compare pages, item page link), `app/[[...path]]/route.ts`.
- Modify `lib/mcp/tools.ts`, `test/mcp.test.ts`.

---

### Task 1: merge_items function and attachment access

**Files:**
- Create: `supabase/migrations/20261228060000_merge_items.sql`
- Create: `supabase/tests/merge.test.sql`

**Interfaces:**
- Produces: `public.merge_items(p_keep uuid, p_drop uuid, p_picks jsonb default '{}') returns uuid` (the kept id), executable by `authenticated`.

- [ ] **Step 1: Write the failing test**

Create `supabase/tests/merge.test.sql`:

```sql
-- merge_items: editors merge two items in one category; viewers and cross-category merges are refused. Rolled back.
begin;
set local storage.allow_delete_query = 'true';

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Merge test failed: %', description;
  end if;
end;
$$;

create function pg_temp.fails(statement text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected failure: %', description;
exception when others then
  if sqlerrm like 'Expected failure:%' then raise; end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text, client uuid default null)
returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', user_id, 'email', email,
    'role', 'authenticated', 'aal', 'aal2') || case when client is null then '{}'::jsonb
    else jsonb_build_object('client_id', client) end)::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', now()),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'member'),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', 'member');
insert into public.categories (id, name, position) values
  ('a0000000-0000-0000-0000-000000000001', 'Alpha', 10),
  ('b0000000-0000-0000-0000-000000000002', 'Beta', 11);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'viewer');
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Dial color', 'text', 0),
  ('f0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'Reference', 'text', 1),
  ('f0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'Bracelet', 'text', 2);
-- K keeps, D is the duplicate, X is in another category, K2/D2 for the connector case.
insert into public.items (id, category_id, title, status) values
  ('10000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001', 'Keep', 'owned'),
  ('10000000-0000-0000-0000-00000000000d', 'a0000000-0000-0000-0000-000000000001', 'Drop', 'sold'),
  ('10000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-000000000002', 'Other category', 'owned'),
  ('10000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000001', 'Keep 2', 'owned'),
  ('10000000-0000-0000-0000-0000000000d2', 'a0000000-0000-0000-0000-000000000001', 'Drop 2', 'owned');
insert into public.item_values (item_id, field_id, value_text) values
  ('10000000-0000-0000-0000-00000000000a', 'f0000000-0000-0000-0000-000000000001', 'Black'),
  ('10000000-0000-0000-0000-00000000000a', 'f0000000-0000-0000-0000-000000000003', 'Oyster'),
  ('10000000-0000-0000-0000-00000000000d', 'f0000000-0000-0000-0000-000000000001', 'Blue'),
  ('10000000-0000-0000-0000-00000000000d', 'f0000000-0000-0000-0000-000000000002', '79030N'),
  ('10000000-0000-0000-0000-00000000000d', 'f0000000-0000-0000-0000-000000000003', 'Jubilee');
insert into public.item_photos (item_id, path, filename, is_cover) values
  ('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a/k.jpg', 'k.jpg', true),
  ('10000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-00000000000d/d.jpg', 'd.jpg', true);
insert into public.tags (id, name, created_by) values
  ('70000000-0000-0000-0000-000000000001', 'Daily', '00000000-0000-0000-0000-000000000001'),
  ('70000000-0000-0000-0000-000000000002', 'Travel', '00000000-0000-0000-0000-000000000001');
insert into public.item_tags (item_id, tag_id) values
  ('10000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '70000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '70000000-0000-0000-0000-000000000002');
insert into public.wear_log (item_id, worn_on, created_by) values
  ('10000000-0000-0000-0000-00000000000a', '2026-12-01', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '2026-12-01', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '2026-12-02', '00000000-0000-0000-0000-000000000001');
insert into public.journal_entries (id, item_id, author_id, author_email, body) values
  ('e0000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Keep entry'),
  ('e0000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Drop entry');
insert into public.journal_sources (entry_id, item_id, kind, ref, created_by) values
  ('e0000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 'plaud', 'rec1', '00000000-0000-0000-0000-000000000001'),
  ('e0000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-00000000000d', 'plaud', 'rec1', '00000000-0000-0000-0000-000000000001');
insert into public.item_valuations (item_id, amount, currency, as_of, source, created_by) values
  ('10000000-0000-0000-0000-00000000000d', 3900, 'USD', '2026-12-20', 'market', '00000000-0000-0000-0000-000000000001');
insert into public.attachments (item_id, path, filename) values
  ('10000000-0000-0000-0000-00000000000d', 'i/10000000-0000-0000-0000-00000000000d/a1000000-0000-0000-0000-000000000001', 'papers.jpg');
insert into storage.objects (bucket_id, name) values
  ('attachments', 'i/10000000-0000-0000-0000-00000000000d/a1000000-0000-0000-0000-000000000001');

set local role authenticated;

-- Viewer can't merge.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.fails($q$select public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000d')$q$, 'viewer merge');

-- Editor: same item and cross-category are refused.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
select pg_temp.fails($q$select public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a')$q$, 'same item');
select pg_temp.fails($q$select public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000b')$q$, 'cross-category');

-- Editor merges D into K: status and dial color from D, reference filled, bracelet kept.
select pg_temp.check(public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000d',
  '{"status": "drop", "fields": {"f0000000-0000-0000-0000-000000000001": "drop"}}') = '10000000-0000-0000-0000-00000000000a', 'returns the kept id');
select pg_temp.check(not exists (select from public.items where id = '10000000-0000-0000-0000-00000000000d'), 'duplicate deleted');
select pg_temp.check((select title = 'Keep' and status = 'sold' from public.items where id = '10000000-0000-0000-0000-00000000000a'), 'title kept, status taken');
select pg_temp.check((select value_text from public.item_values where item_id = '10000000-0000-0000-0000-00000000000a'
  and field_id = 'f0000000-0000-0000-0000-000000000001') = 'Blue', 'picked field taken from the duplicate');
select pg_temp.check((select value_text from public.item_values where item_id = '10000000-0000-0000-0000-00000000000a'
  and field_id = 'f0000000-0000-0000-0000-000000000002') = '79030N', 'empty field filled');
select pg_temp.check((select value_text from public.item_values where item_id = '10000000-0000-0000-0000-00000000000a'
  and field_id = 'f0000000-0000-0000-0000-000000000003') = 'Oyster', 'unpicked filled field kept');
select pg_temp.check((select count(*) from public.item_photos where item_id = '10000000-0000-0000-0000-00000000000a') = 2, 'photos moved');
select pg_temp.check((select count(*) from public.item_photos where item_id = '10000000-0000-0000-0000-00000000000a' and is_cover) = 1
  and (select path from public.item_photos where item_id = '10000000-0000-0000-0000-00000000000a' and is_cover) like '%/k.jpg', 'kept cover stays the cover');
select pg_temp.check((select count(*) from public.item_tags where item_id = '10000000-0000-0000-0000-00000000000a') = 2, 'tags unioned once');
select pg_temp.check((select count(*) from public.wear_log where item_id = '10000000-0000-0000-0000-00000000000a') = 2, 'wear days unioned once');
select pg_temp.check((select item_id from public.journal_entries where id = 'e0000000-0000-0000-0000-00000000000d') = '10000000-0000-0000-0000-00000000000a', 'journal moved');
select pg_temp.check((select count(*) from public.journal_sources where item_id = '10000000-0000-0000-0000-00000000000a' and ref = 'rec1') = 1, 'duplicate source kept once');
select pg_temp.check((select count(*) from public.item_valuations where item_id = '10000000-0000-0000-0000-00000000000a') = 1, 'valuation moved');
select pg_temp.check((select item_id from public.attachments where filename = 'papers.jpg') = '10000000-0000-0000-0000-00000000000a', 'attachment moved');
select pg_temp.check(exists (select from storage.objects where bucket_id = 'attachments'
  and name = 'i/10000000-0000-0000-0000-00000000000d/a1000000-0000-0000-0000-000000000001'), 'moved attachment file still readable');

-- Connector sign-in with edit access can merge (it can't delete items directly).
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'c1000000-0000-0000-0000-000000000001');
select pg_temp.check(public.merge_items('10000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-0000000000d2') is not null, 'connector merge');
select pg_temp.check(not exists (select from public.items where id = '10000000-0000-0000-0000-0000000000d2'), 'connector duplicate deleted');

rollback;
```

- [ ] **Step 2: Run test to verify it fails**

Run: `DOCKER_HOST=unix:///var/folders/gc/rxmbjjsj6714psytcrsgg0j40000gn/T/podman/podman-machine-default-api.sock /opt/homebrew/bin/supabase test db`
Expected: `merge.test.sql` fails with `function public.merge_items(...) does not exist` (raised inside the first `fails` call as an expected failure, then at the first `check` that calls it). Other suites pass.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261228060000_merge_items.sql`:

```sql
-- Merge two items in one category: the kept item takes the duplicate's records, then the duplicate is deleted.
-- Definer so connector sign-ins, which can't delete items, can merge where they can edit.
create function public.merge_items(p_keep uuid, p_drop uuid, p_picks jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  keep_category uuid;
  drop_category uuid;
  picks jsonb := coalesce(p_picks -> 'fields', '{}'::jsonb);
begin
  if p_keep is null or p_drop is null or p_keep = p_drop then
    raise exception 'Choose two different items.' using errcode = '22023';
  end if;
  select category_id into keep_category from public.items where id = p_keep for update;
  select category_id into drop_category from public.items where id = p_drop for update;
  if keep_category is null or drop_category is null then
    raise exception 'That item could not be found.' using errcode = '22023';
  end if;
  if (select watch_inventory_private.can_edit(keep_category)) is not true then
    raise exception 'You have read-only access to this category.' using errcode = '42501';
  end if;
  if keep_category <> drop_category then
    raise exception 'Both items must be in the same category.' using errcode = '22023';
  end if;

  update public.items k set
    title = case when p_picks ->> 'title' = 'drop' then d.title else k.title end,
    status = case when p_picks ->> 'status' = 'drop' then d.status else k.status end
  from public.items d where k.id = p_keep and d.id = p_drop;

  -- 'drop' takes the duplicate's value, even empty; no pick fills only empty fields.
  delete from public.item_values where item_id = p_keep and picks ->> field_id::text = 'drop';
  update public.item_values d set item_id = p_keep
    where d.item_id = p_drop and (picks ->> d.field_id::text = 'drop'
      or (picks ->> d.field_id::text is null and not exists (
        select 1 from public.item_values k where k.item_id = p_keep and k.field_id = d.field_id)));

  update public.item_photos set is_cover = false
    where item_id = p_drop and exists (select 1 from public.item_photos where item_id = p_keep and is_cover);
  update public.item_photos set item_id = p_keep where item_id = p_drop;
  update public.journal_entries set item_id = p_keep where item_id = p_drop;
  delete from public.journal_sources d where d.item_id = p_drop and exists (
    select 1 from public.journal_sources k where k.item_id = p_keep and k.kind = d.kind and k.ref = d.ref);
  update public.journal_sources set item_id = p_keep where item_id = p_drop;
  update public.attachments set item_id = p_keep where item_id = p_drop;
  insert into public.item_tags (item_id, tag_id, created_at)
    select p_keep, tag_id, created_at from public.item_tags where item_id = p_drop on conflict do nothing;
  update public.item_valuations set item_id = p_keep where item_id = p_drop;
  update public.service_records set item_id = p_keep where item_id = p_drop;
  update public.accuracy_checks set item_id = p_keep where item_id = p_drop;
  insert into public.wear_log (item_id, worn_on, created_by, created_at)
    select p_keep, worn_on, created_by, created_at from public.wear_log where item_id = p_drop on conflict do nothing;
  insert into public.reminder_log (item_id, kind, due_on, sent_at)
    select p_keep, kind, due_on, sent_at from public.reminder_log where item_id = p_drop on conflict do nothing;
  update public.blog_posts set item_id = p_keep where item_id = p_drop;
  delete from public.items where id = p_drop;
  return p_keep;
end;
$$;
revoke all on function public.merge_items(uuid, uuid, jsonb) from public, anon;
grant execute on function public.merge_items(uuid, uuid, jsonb) to authenticated;

-- Files under i/<merged item>/ still belong to their attachments row.
create or replace function watch_inventory_private.attachment_object_category(object_name text)
returns uuid language sql stable security definer set search_path = '' as $$
  select case
    when split_part(object_name, '/', 2) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then null
    when split_part(object_name, '/', 1) = 'c' then split_part(object_name, '/', 2)::uuid
    when split_part(object_name, '/', 1) = 'i' then coalesce(
      watch_inventory_private.item_category(split_part(object_name, '/', 2)::uuid),
      (select watch_inventory_private.item_category(a.item_id) from public.attachments a where a.path = object_name))
  end;
$$;
```

If a table has a trigger or constraint that blocks one of these statements (eg: an update trigger on `journal_entries`), fix it inside `merge_items` with the narrowest change and say so in the report; do not loosen any policy.

- [ ] **Step 4: Run tests to verify they pass**

Run: `DOCKER_HOST=unix:///var/folders/gc/rxmbjjsj6714psytcrsgg0j40000gn/T/podman/podman-machine-default-api.sock /opt/homebrew/bin/supabase migration up && DOCKER_HOST=unix:///var/folders/gc/rxmbjjsj6714psytcrsgg0j40000gn/T/podman/podman-machine-default-api.sock /opt/homebrew/bin/supabase test db`
Expected: 9 of 9 suites pass.

- [ ] **Step 5: Propose a commit message**

```
feat(Merge): add merge_items database function
```

---

### Task 2: Merge pages on the web

**Files:**
- Create: `lib/merge.ts`, `test/merge.test.ts`
- Modify: `lib/views.ts` (append merge pages after `itemDetail`; add the link in `itemDetail`)
- Modify: `app/[[...path]]/route.ts`

**Interfaces:**
- Consumes: `public.merge_items(p_keep, p_drop, p_picks)` from Task 1.
- Produces (used by Task 3): `export type MergePicks = { title?: 'keep' | 'drop'; status?: 'keep' | 'drop'; fields?: Record<string, 'keep' | 'drop'> }` and `export function picksFromLabels(labels: string[], fields: CategoryField[]): MergePicks` in `lib/merge.ts` (throws `InputError` for an unknown label).

- [ ] **Step 1: Write the failing tests**

Create `test/merge.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

const K = '10000000-0000-0000-0000-00000000000a';
const D = '10000000-0000-0000-0000-00000000000d';
const fields = [
  { id: 'f1', category_id: 'A', label: 'Dial color', field_type: 'text', options: null, position: 0, required: false },
  { id: 'f2', category_id: 'A', label: 'Reference', field_type: 'text', options: null, position: 1, required: false },
] as any[];
const cat = { id: 'A', name: 'Things', icon_path: null, icon_title: null, hide_name: false, position: 0 } as any;

test('picksFromForm turns radio item ids into keep and drop', async () => {
  const { picksFromForm } = await import('../lib/merge.ts');
  const form = new FormData();
  form.set('pick:title', D);
  form.set('pick:f1', K);
  form.set('pick:f2', 'junk');
  assert.deepEqual(picksFromForm(form, K, D, fields), { title: 'drop', fields: { f1: 'keep' } });
});

test('picksFromLabels maps detail labels, title and status; unknown labels refused', async () => {
  const { picksFromLabels } = await import('../lib/merge.ts');
  assert.deepEqual(picksFromLabels([' dial COLOR', 'Status'], fields), { status: 'drop', fields: { f1: 'drop' } });
  assert.deepEqual(picksFromLabels([], fields), { fields: {} });
  assert.throws(() => picksFromLabels(['Strap'], fields), /No detail named "Strap"/);
});

test('compare page lists only differing details and defaults to the filled side', async () => {
  const { mergeComparePage } = await import('../lib/views.ts');
  const a = { id: K, category_id: 'A', title: 'Keep <1>', created_at: '', status: 'owned' } as any;
  const b = { id: D, category_id: 'A', title: 'Drop', created_at: '', status: 'owned' } as any;
  const html = mergeComparePage(cat, fields,
    [a, [{ item_id: K, field_id: 'f1', value_text: 'Black' }] as any, { photos: 2, entries: 1, attachments: 0 }],
    [b, [{ item_id: D, field_id: 'f1', value_text: 'Black' }, { item_id: D, field_id: 'f2', value_text: '79030N' }] as any, { photos: 1, entries: 0, attachments: 3 }]);
  assert.match(html, new RegExp(`<form method="post" action="/c/A/${K}/merge"[^>]*data-confirm=`));
  assert.match(html, new RegExp(`<input type="hidden" name="with" value="${D}">`));
  assert.match(html, new RegExp(`name="keep" value="${K}" checked> Keep &lt;1&gt;`));
  assert.match(html, /2 photo\(s\), 1 journal entry, 0 attachment\(s\)/);
  assert.match(html, /<legend>Title<\/legend>/);
  assert.doesNotMatch(html, /<legend>Status<\/legend>/);
  assert.doesNotMatch(html, /<legend>Dial color<\/legend>/);
  assert.match(html, new RegExp(`name="pick:f2" value="${K}"> <span class="muted">Empty</span>`));
  assert.match(html, new RegExp(`name="pick:f2" value="${D}" checked> 79030N`));
  assert.doesNotMatch(html, /watch/i);
});

test('pick page links each candidate to the compare step', async () => {
  const { mergePickPage } = await import('../lib/views.ts');
  const item = { id: K, category_id: 'A', title: 'Keep', created_at: '' } as any;
  const html = mergePickPage(cat, item, [{ id: D, category_id: 'A', title: 'Drop <2>', created_at: '', status: 'owned' } as any], 'dr');
  assert.match(html, new RegExp(`href="/c/A/${K}/merge\\?with=${D}">Drop &lt;2&gt;</a>`));
  assert.match(html, /name="q" value="dr"/);
  assert.match(mergePickPage(cat, item, [], ''), /No other items match/);
});

test('item page offers merge to editors only', async () => {
  const { itemDetail } = await import('../lib/views.ts');
  const item = { id: K, category_id: 'A', title: 'Keep', created_at: '' } as any;
  const editor = { user_id: 'e', email: 'e', role: 'member', access: { A: 'editor' } } as any;
  const viewer = { user_id: 'v', email: 'v', role: 'member', access: { A: 'viewer' } } as any;
  assert.match(itemDetail(cat, [], item, [], [], [], [], editor), new RegExp(`href="/c/A/${K}/merge">Merge with another item</a>`));
  assert.doesNotMatch(itemDetail(cat, [], item, [], [], [], [], viewer), /\/merge"/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/merge.test.ts`
Expected: FAIL with "Cannot find module" for `lib/merge.ts` and "is not a function" for the views.

- [ ] **Step 3: Add the pages to `lib/views.ts`**

In `itemDetail`, replace:

```ts
      <p class="inline-actions">${editable ? `<a class="button secondary" href="/c/${category.id}/${item.id}/edit">Edit item</a>` : ''}
```

with:

```ts
      <p class="inline-actions">${editable ? `<a class="button secondary" href="/c/${category.id}/${item.id}/edit">Edit item</a>
        <a class="button secondary" href="/c/${category.id}/${item.id}/merge">Merge with another item</a>` : ''}
```

Add `MergeCounts` to the type import from `./merge.ts` at the top of `lib/views.ts`:

```ts
import type { MergeCounts } from './merge.ts';
```

Append after `itemDetail`:

```ts
// ---- Merge items ----

export function mergePickPage(category: Category, item: Item, candidates: Item[], q: string) {
  const base = `/c/${category.id}/${item.id}/merge`;
  return `<section class="section"><p class="manufacturer">${e(category.name)}</p><h1>Merge ${e(item.title)}</h1>
  <p>Choose the item that duplicates this one. You compare them before anything changes.</p>
  <form method="get" action="${base}" class="inline-actions"><label>Find by title <input type="search" name="q" value="${e(q)}" maxlength="100"></label>
    <button class="button secondary">Search</button></form>
  ${candidates.length ? `<ul>${candidates.map((c) => `<li><a href="${base}?with=${c.id}">${e(c.title)}</a> ${statusBadge(c)}</li>`).join('')}</ul>`
    : '<p class="muted">No other items match.</p>'}
  <p><a href="/c/${category.id}/${item.id}">Back to the item</a></p></section>`;
}

type MergeSide = [Item, ItemValue[], MergeCounts];

export function mergeComparePage(category: Category, fields: CategoryField[], [a, aValues, aCounts]: MergeSide, [b, bValues, bCounts]: MergeSide) {
  const aBy = new Map(aValues.map((v) => [v.field_id, v]));
  const bBy = new Map(bValues.map((v) => [v.field_id, v]));
  const rows: [string, string, string, string][] = [
    ['title', 'Title', a.title, b.title],
    ['status', 'Status', statusLabels[a.status ?? 'owned'], statusLabels[b.status ?? 'owned']],
    ...fields.map((f): [string, string, string, string] =>
      [f.id, f.label, String(displayFieldValue(f, aBy.get(f.id))), String(displayFieldValue(f, bBy.get(f.id)))]),
  ];
  const shown = (text: string) => text === '' ? '<span class="muted">Empty</span>' : e(text);
  const choice = ([key, label, x, y]: [string, string, string, string]) => `<fieldset><legend>${e(label)}</legend>
    <label class="check"><input type="radio" name="pick:${key}" value="${a.id}"${x !== '' || y === '' ? ' checked' : ''}> ${shown(x)}</label>
    <label class="check"><input type="radio" name="pick:${key}" value="${b.id}"${x === '' && y !== '' ? ' checked' : ''}> ${shown(y)}</label></fieldset>`;
  const differing = rows.filter(([, , x, y]) => x !== y);
  const moves = (c: MergeCounts) => `${c.photos} photo(s), ${c.entries} journal entr${c.entries === 1 ? 'y' : 'ies'}, ${c.attachments} attachment(s)`;
  return `<section class="section"><p class="manufacturer">${e(category.name)}</p><h1>Merge items</h1>
  <p>The item you keep gets the other item's photos, journal, attachments, tags, values, service, accuracy checks and wear. The other item is then deleted. This can't be undone.</p>
  <form method="post" action="/c/${category.id}/${a.id}/merge" class="stack" data-confirm="Merge these items? The other item will be deleted.">
    <input type="hidden" name="with" value="${b.id}">
    <fieldset><legend>Item to keep</legend>
      <label class="check"><input type="radio" name="keep" value="${a.id}" checked> ${e(a.title)} <span class="muted">(${moves(aCounts)})</span></label>
      <label class="check"><input type="radio" name="keep" value="${b.id}"> ${e(b.title)} <span class="muted">(${moves(bCounts)})</span></label></fieldset>
    ${differing.length ? `<h2>Details that differ</h2>${differing.map(choice).join('')}` : '<p class="muted">Their details match.</p>'}
    <p class="inline-actions"><button class="button">Merge items</button><a class="button secondary" href="/c/${category.id}/${a.id}">Cancel</a></p>
  </form></section>`;
}
```

Make sure `statusLabels` and `displayFieldValue` are already imported from `./model.ts` at the top of `lib/views.ts` (they are, as of this plan).

- [ ] **Step 4: Create `lib/merge.ts`**

```ts
import { getCategory, getFields, getItem, requireEditor } from './collection.ts';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, uuid } from './model.ts';
import type { CategoryField, Item, ItemValue, Member } from './model.ts';
import { mergeComparePage, mergePickPage, page } from './views.ts';

type Side = 'keep' | 'drop';
export type MergePicks = { title?: Side; status?: Side; fields?: Record<string, Side> };
export type MergeCounts = { photos: number; entries: number; attachments: number };

// Radio values name the item whose value wins.
export function picksFromForm(form: FormData, keepId: string, dropId: string, fields: CategoryField[]): MergePicks {
  const side = (key: string): Side | undefined => {
    const value = form.get(`pick:${key}`);
    return value === dropId ? 'drop' : value === keepId ? 'keep' : undefined;
  };
  const picks: MergePicks = {};
  const title = side('title');
  if (title) picks.title = title;
  const status = side('status');
  if (status) picks.status = status;
  picks.fields = {};
  for (const f of fields) {
    const chosen = side(f.id);
    if (chosen) picks.fields[f.id] = chosen;
  }
  return picks;
}

// Labels whose value should come from the duplicate, as get_item shows them, plus "title" and "status".
export function picksFromLabels(labels: string[], fields: CategoryField[]): MergePicks {
  const picks: MergePicks = {};
  const chosen: Record<string, Side> = {};
  for (const label of labels) {
    const name = label.trim().toLowerCase();
    if (name === 'title') picks.title = 'drop';
    else if (name === 'status') picks.status = 'drop';
    else {
      const field = fields.find((f) => f.label.toLowerCase() === name);
      if (!field) throw new InputError(`No detail named "${label.trim()}".`);
      chosen[field.id] = 'drop';
    }
  }
  picks.fields = chosen;
  return picks;
}

async function itemValues(db: Database, itemId: string) {
  return (ensure(await db.from('item_values').select('*').eq('item_id', itemId)) ?? []) as ItemValue[];
}

async function counts(db: Database, itemId: string): Promise<MergeCounts> {
  const count = async (table: string) => {
    const result = await db.from(table).select('id', { count: 'exact', head: true }).eq('item_id', itemId);
    ensure(result);
    return result.count ?? 0;
  };
  const [photos, entries, attachments] = await Promise.all([count('item_photos'), count('journal_entries'), count('attachments')]);
  return { photos, entries, attachments };
}

// GET /c/<category>/<item>/merge, then ?with=<other item> for the compare step.
export async function mergeGet(db: Database, member: Member, categoryId: string, itemId: string, url: URL) {
  requireEditor(member, categoryId);
  const [category, fields, item] = await Promise.all([getCategory(db, categoryId), getFields(db, categoryId), getItem(db, itemId, categoryId)]);
  const otherId = url.searchParams.get('with') ?? '';
  if (!uuid(otherId) || otherId === itemId) {
    const q = (url.searchParams.get('q') ?? '').replace(/[%_,()\\]/g, ' ').trim().slice(0, 100);
    const base = db.from('items').select('id, category_id, title, created_at, status').eq('category_id', categoryId).neq('id', itemId);
    const candidates = (ensure(await (q ? base.ilike('title', `%${q}%`) : base).order('title').limit(50)) ?? []) as Item[];
    return html(page('Merge items', mergePickPage(category, item, candidates, q), member));
  }
  const other = await getItem(db, otherId, categoryId);
  const [values, otherValues, itemCounts, otherCounts] = await Promise.all([
    itemValues(db, itemId), itemValues(db, otherId), counts(db, itemId), counts(db, otherId)]);
  return html(page('Merge items', mergeComparePage(category, fields, [item, values, itemCounts], [other, otherValues, otherCounts]), member));
}

// POST /c/<category>/<item>/merge with keep, with and pick:* fields.
export async function mergePost(db: Database, member: Member, categoryId: string, itemId: string, form: FormData) {
  requireEditor(member, categoryId);
  const otherId = String(form.get('with') ?? '');
  const keepId = String(form.get('keep') ?? '');
  if (!uuid(otherId) || otherId === itemId || (keepId !== itemId && keepId !== otherId)) {
    throw new InputError('Choose the two items and the one to keep.');
  }
  const dropId = keepId === itemId ? otherId : itemId;
  const fields = await getFields(db, categoryId);
  const { error } = await db.rpc('merge_items', { p_keep: keepId, p_drop: dropId, p_picks: picksFromForm(form, keepId, dropId, fields) });
  if (error) {
    console.error('Merge failed', error.code);
    if (error.code === '42501') throw new HttpError(403, 'You have read-only access to this category.');
    if (error.code === '22023') throw new InputError(error.message);
    throw new HttpError(500, 'The items could not be merged. Try again.');
  }
  return redirect(`/c/${categoryId}/${keepId}?${new URLSearchParams({ message: 'Items merged.' })}`);
}
```

- [ ] **Step 5: Wire the routes in `app/[[...path]]/route.ts`**

Add the import:

```ts
import { mergeGet, mergePost } from '../../lib/merge.ts';
```

In `GET`, inside `if (section === 'c' && uuid(p1)) {`, before the `if (p2 === 'new' || ...)` line:

```ts
      if (uuid(p2) && p3 === 'merge' && parts.length === 4) return await mergeGet(db, member, p1, p2, url);
```

In `POST`, inside `if (section === 'c' && uuid(p1)) {`, before the `if (uuid(p2) && p3 === 'journal' ...)` line:

```ts
      if (uuid(p2) && p3 === 'merge' && !p4) return await mergePost(db, member, p1, p2, form);
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `node --test test/merge.test.ts && npm test && npm run check && npm run build`
Expected: all pass; check and build clean.

- [ ] **Step 7: Propose a commit message**

```
feat(Merge): merge duplicate items from the item page
```

---

### Task 3: merge_items connector tool

**Files:**
- Modify: `lib/mcp/tools.ts`
- Modify: `test/mcp.test.ts`

**Interfaces:**
- Consumes: `picksFromLabels(labels, fields)` and `MergePicks` from `lib/merge.ts` (Task 2); `public.merge_items` (Task 1).
- Produces: tool `merge_items` with input `{ keep_item_id: uuid, drop_item_id: uuid, take_from_drop: string[] }`, returning `{ item_id, merged, link }`.

- [ ] **Step 1: Write the failing tests**

Append to `test/mcp.test.ts`:

```ts
test('merge_items: schema, destructive and not idempotent', async () => {
  const { schemas, definitions } = await import('../lib/mcp/tools.ts');
  const keep_item_id = '10000000-0000-0000-0000-00000000000a';
  const drop_item_id = '10000000-0000-0000-0000-00000000000d';
  assert.deepEqual(schemas.merge.parse({ keep_item_id, drop_item_id }).take_from_drop, []);
  assert.equal(schemas.merge.safeParse({ keep_item_id, drop_item_id: 'x' }).success, false);
  assert.equal(schemas.merge.safeParse({ keep_item_id, drop_item_id, take_from_drop: ['x'.repeat(101)] }).success, false);
  const def = definitions.find((d) => d.name === 'merge_items');
  assert.ok(def);
  assert.deepEqual(def.annotations, { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false });
});

test('merge_items maps labels to picks and calls merge_items', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const K = '10000000-0000-0000-0000-00000000000a';
  const D = '10000000-0000-0000-0000-00000000000d';
  const rows: Record<string, unknown> = {
    items: { id: K, title: 'Keep', category_id: 'A', categories: { name: 'Things' } },
    category_fields: [{ id: 'f1', category_id: 'A', label: 'Dial color', field_type: 'text', options: null, position: 0, required: false }],
  };
  // Every builder call returns the chain; awaiting it yields the table's rows.
  const chain = (table: string): any => new Proxy({}, {
    get: (_, key) => key === 'then' ? (resolve: (v: unknown) => void) => resolve({ data: rows[table], error: null }) : () => chain(table),
  });
  const calls: unknown[] = [];
  const db = { from: chain, rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: K, error: null }; } };
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: {} } as any;
  const out = await tools.merge_items({ db: db as any, member: owner, origin: 'https://z.test' },
    { keep_item_id: K, drop_item_id: D, take_from_drop: ['dial color', 'title'] });
  assert.deepEqual(calls, [['merge_items', { p_keep: K, p_drop: D, p_picks: { title: 'drop', fields: { f1: 'drop' } } }]]);
  assert.equal(out.item_id, K);
  assert.equal(out.merged, D);
  assert.match(out.link, new RegExp(`^https://z.test/c/A/${K}`));
  await assert.rejects(tools.merge_items({ db: db as any, member: owner, origin: 'https://z.test' },
    { keep_item_id: K, drop_item_id: D, take_from_drop: ['Strap'] }), /No detail named "Strap"/);
  const viewer = { user_id: 'v', email: 'v', role: 'member', access: { A: 'viewer' } } as any;
  await assert.rejects(tools.merge_items({ db: db as any, member: viewer, origin: 'https://z.test' },
    { keep_item_id: K, drop_item_id: D, take_from_drop: [] }), /edit access/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test test/mcp.test.ts`
Expected: FAIL (`schemas.merge` undefined, `tools.merge_items` not a function).

- [ ] **Step 3: Implement**

In `lib/mcp/tools.ts`:

Add the import:

```ts
import { picksFromLabels } from '../merge.ts';
```

Add to `schemas` (after `deletePhotos`):

```ts
  merge: z.object({
    keep_item_id: uuid,
    drop_item_id: uuid,
    take_from_drop: z.array(z.string().min(1).max(100)).max(100).default([])
      .describe('Details whose value should come from the dropped item, by label as get_item shows them, plus "title" or "status". Others keep the kept item\'s value; empty ones are filled from the dropped item.'),
  }),
```

Add to `tools` (after `delete_inbox_photos`):

```ts
  async merge_items(ctx: Ctx, { keep_item_id, drop_item_id, take_from_drop }: z.infer<typeof schemas.merge>) {
    const item = await itemRow(ctx.db, keep_item_id);
    if (!canEdit(ctx.member, item.category_id)) throw new ToolError(`You don't have edit access for this category.`);
    const fields = (check(await ctx.db.from('category_fields').select('*').eq('category_id', item.category_id), 'read item details') ?? []) as CategoryField[];
    let picks;
    try {
      picks = picksFromLabels(take_from_drop, fields);
    } catch (error) {
      throw new ToolError((error as Error).message);
    }
    check(await ctx.db.rpc('merge_items', { p_keep: keep_item_id, p_drop: drop_item_id, p_picks: picks }), 'merge these items');
    return { item_id: keep_item_id, merged: drop_item_id, link: itemLink(ctx.origin, item.category_id, keep_item_id) };
  },
```

Add to `definitions` (after `delete_inbox_photos`):

```ts
  { name: 'merge_items', title: 'Merge two items', input: schemas.merge, annotations: { ...destructive, idempotentHint: false },
    description: 'Merge a duplicate into another item in the same category: photos, journal, attachments, tags, values, service, '
      + 'accuracy checks and wear move to the kept item, then the duplicate is deleted. Cannot be undone; show both items '
      + 'with get_item and get a go-ahead first.' },
```

Append to `instructions`:

```ts
  + ' To merge duplicates, show both with get_item, get a go-ahead, then use merge_items.'
```

`CategoryField` must be in the `lib/mcp/tools.ts` type imports from `../model.ts`; add it if missing.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test test/mcp.test.ts && npm test && npm run check && npm run build`
Expected: all pass; check and build clean.

- [ ] **Step 5: Propose a commit message**

```
feat(MCP): add merge_items tool
```

---

### Task 4: Final checks and local smoke

- [ ] **Step 1: Full suite**

Run: `supabase test db && npm test && npm run check && npm run build` (with the `DOCKER_HOST` prefix for `supabase`).
Expected: 9 of 9 database suites, all unit tests, clean check, build ok.

- [ ] **Step 2: Local smoke against the Supabase stack**

Insert fixtures with `psql` on the local `DB_URL`: an owner member, an approved connector client (as in the photo inbox smoke), a category with two text fields, and two items with values, a photo row and file in `watch-photos`, and an attachment row and file under `attachments/i/{drop}/`. Mint an HS256 JWT with the local `JWT_SECRET` and call `mergePost`'s RPC path through `databaseForToken`. Check: the duplicate is gone, picks applied, and both the photo and the attachment file download with the member token. Repeat once with `tools.merge_items` and a token carrying the connector `client_id`. Run `supabase db reset` afterwards.

- [ ] **Step 3: Live check (after deploy, by the user)**

1. On an item page: Merge with another item, search, pick the duplicate, choose values, merge. The kept item shows everything; the duplicate's address returns not found.
2. From a Claude chat: "merge these two duplicates" with both shown first.

- [ ] **Step 4: Propose one commit message for everything uncommitted**

Run `git status`, then propose one message covering all of it.
