# Multi-category collection (jewelry) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the watches-only app into a multi-category collection where the owner defines categories (with an uploaded icon and owner-defined fields), items carry per-category field values, and sharing is a per-category role (Editor/Viewer/None) per person.

**Architecture:** A generic `items` + `category_fields` + `item_values` model replaces the single `watches` table. Access resolves per category through SECURITY DEFINER helpers and RLS. The app keeps its current shape: `app/[[...path]]/route.ts` dispatches to `lib/*` modules that query Supabase (RLS-enforced) and render HTML from `lib/views.ts`.

**Tech Stack:** Next.js 16 (App Router, node runtime), TypeScript, HTMX, Supabase (Postgres + Auth + Storage), `node:test`.

## Global Constraints

- Node.js 24; TypeScript strict; `npm run check` (`next typegen && tsc --noEmit`), `npm test` (`node --test test/*.test.ts`), and `npm run build` must all pass.
- No new npm dependencies.
- All DB changes go in one new file under `supabase/migrations/` named `YYYYMMDDHHMMSS_multi_category.sql`; never edit the existing `20261206000000_watch_inventory.sql`.
- RLS stays enabled on every public table; grants are explicit (follow the existing migration's revoke-then-grant pattern).
- HTML is built with the existing `escape as e` helper; never interpolate unescaped user input.
- Site name is "Zeit Safe" (already applied).
- **Project rule: do not run `git commit`.** The commit steps below name the message to apply; the human applies commits. Treat "Commit" steps as "stage + hand the human this message".

---

## File structure

- `supabase/migrations/<ts>_multi_category.sql` — new schema, seeds, data migration, RLS, storage. (Task 1)
- `supabase/tests/permissions.test.sql` — extend for per-category grants. (Task 1)
- `lib/model.ts` — generic types (`Category`, `CategoryField`, `Item`, `ItemValue`, `Grant`), field value parsing/validation, item title. (Task 2)
- `lib/http.ts` — `Member` carries `role` + `access` map; `canView`/`canEdit` by category. (Task 3)
- `lib/categories.ts` — NEW. Owner category + field CRUD, icon upload wiring. (Task 4)
- `lib/collection.ts` — rewrite watch CRUD to generic items: chooser, category list, item detail/form/save/delete, journal. (Task 5)
- `lib/views.ts` — category chooser, item list (gallery+table from fields), item form generator, item detail, category management, sharing matrix. (Tasks 4,5,6,8)
- `lib/media.ts` — item photos, category icon object, export across categories. (Task 7)
- `lib/sharing.ts` — per-category role matrix for invites + members. (Task 8)
- `lib/blog.ts` — associated item across categories. (Task 9)
- `app/[[...path]]/route.ts` — routes for `/c/<cat>`, item detail, `/categories`, icon upload. (Task 10)
- `public/site.js`, `.env.example`, `README.md`, `HANDOFF.md` — final generalizations + docs. (Task 11)

Dependency order: 1 → 2 → 3 → (4,5,7 can interleave; 5 depends on 2,3; 7 depends on 2) → 6 (views used by 4/5) → 8 → 9 → 10 → 11.

---

## Task 1: Database migration + permission tests

**Files:**
- Create: `supabase/migrations/<ts>_multi_category.sql`
- Modify: `supabase/tests/permissions.test.sql`

**Interfaces:**
- Produces (SQL): tables `categories`, `category_fields`, `items`, `item_values`, `item_photos`, `member_categories`, `invite_categories`; `journal_entries.item_id`, `blog_posts.item_id`; helpers `watch_inventory_private.is_owner()`, `watch_inventory_private.category_role(uuid)`, `watch_inventory_private.can_view(uuid)`, `watch_inventory_private.can_edit(uuid)`, `watch_inventory_private.item_category(uuid)`; buckets `category-icons`, reuse `watch-photos` for item photos; RPC `claim_collection_invite()` updated; view `published_blog_posts` rebuilt.
- Field type set: `text | number | date | money | boolean | select`.

- [ ] **Step 1: Write the migration file**

Create `supabase/migrations/<ts>_multi_category.sql` (use a timestamp after `20261206000000`, e.g. `20261208000000`). Full SQL:

```sql
-- Categories, owner-defined fields, generic items.
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  icon_path text,
  position int not null default 0,
  created_at timestamptz not null default now()
);

create table public.category_fields (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories (id) on delete cascade,
  label text not null,
  field_type text not null check (field_type in ('text','number','date','money','boolean','select')),
  options text[],
  position int not null default 0,
  required boolean not null default false
);
create index category_fields_category on public.category_fields (category_id, position);

create table public.items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories (id) on delete cascade,
  title text not null,
  created_at timestamptz not null default now()
);
create index items_category_created on public.items (category_id, created_at);

create table public.item_values (
  item_id uuid not null references public.items (id) on delete cascade,
  field_id uuid not null references public.category_fields (id) on delete cascade,
  value_text text,
  value_number numeric,
  value_date date,
  value_bool boolean,
  value_currency text,
  primary key (item_id, field_id)
);

create table public.item_photos (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.items (id) on delete cascade,
  path text not null unique,
  filename text not null,
  is_cover boolean not null default false,
  created_at timestamptz not null default now()
);
create index item_photos_item on public.item_photos (item_id);
create unique index item_photos_one_cover on public.item_photos (item_id) where is_cover;

-- Per-category grants for non-owner members and invites.
create table public.member_categories (
  user_id uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  role text not null check (role in ('editor','viewer')),
  primary key (user_id, category_id)
);
create table public.invite_categories (
  email text not null references public.collection_invites (email) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  role text not null check (role in ('editor','viewer')),
  primary key (email, category_id)
);

-- journal + blog switch to items.
alter table public.journal_entries add column item_id uuid references public.items (id) on delete cascade;
alter table public.blog_posts add column item_id uuid references public.items (id) on delete set null;

-- members.role widens to owner|member (drop old editor/viewer check).
alter table public.members drop constraint members_role_check;
alter table public.members add constraint members_role_check check (role in ('owner','member'));

-- Seed categories.
insert into public.categories (name, position) values
  ('Watches', 0), ('Rings', 1), ('Bracelets', 2), ('Necklaces', 3), ('Earrings', 4);

-- Seed fields. Watches: existing columns. Jewelry: shared set.
insert into public.category_fields (category_id, label, field_type, position, required)
select c.id, f.label, f.field_type, f.position, f.required
from public.categories c
join (values
  ('manufacturer','text',0,false),('model','text',1,false),('reference','text',2,false),
  ('serial_number','text',3,false),('purchase_date','date',4,false),('purchase_price','money',5,false),
  ('dial_color','text',6,false),('case_material','text',7,false),('movement_type','text',8,false),
  ('caliber','text',9,false),('lug_width','number',10,false)
) as f(label,field_type,position,required) on c.name = 'Watches';

insert into public.category_fields (category_id, label, field_type, position, required)
select c.id, f.label, f.field_type, f.position, f.required
from public.categories c
join (values
  ('size','number',0,false),('stone_type','text',1,false),('stone_size','text',2,false),
  ('manufacturer','text',3,false),('model','text',4,false),('reference','text',5,false),
  ('serial_number','text',6,false),('purchase_date','date',7,false),('purchase_price','money',8,false)
) as f(label,field_type,position,required) on c.name in ('Rings','Bracelets','Necklaces','Earrings');

-- Migrate watch rows -> items + item_values (Watches category).
with w as (select id from public.categories where name = 'Watches')
insert into public.items (id, category_id, title, created_at)
select watch.id, (select id from w), nullif(trim(coalesce(watch.manufacturer,'') || ' ' || coalesce(watch.model,'')), ''), watch.created_at
from public.watches watch;
-- Keep item.id = old watch.id so photos/journal/blog relink by id.
update public.items set title = 'Untitled' where title is null;

insert into public.item_values (item_id, field_id, value_text, value_number, value_date, value_currency)
select watch.id, cf.id,
  case cf.field_type when 'text' then
    case cf.label
      when 'manufacturer' then watch.manufacturer when 'model' then watch.model
      when 'reference' then watch.reference when 'serial_number' then watch.serial_number
      when 'dial_color' then watch.dial_color when 'case_material' then watch.case_material
      when 'movement_type' then watch.movement_type when 'caliber' then watch.caliber end
  end,
  case when cf.field_type = 'money' and cf.label = 'purchase_price' then watch.purchase_price
       when cf.field_type = 'number' and cf.label = 'lug_width' then watch.lug_width end,
  case when cf.field_type = 'date' and cf.label = 'purchase_date' then watch.purchase_date end,
  case when cf.field_type = 'money' and cf.label = 'purchase_price' then watch.currency end
from public.watches watch
join public.category_fields cf on cf.category_id = (select id from public.categories where name = 'Watches')
where (cf.field_type = 'text' and case cf.label
        when 'manufacturer' then watch.manufacturer when 'model' then watch.model
        when 'reference' then watch.reference when 'serial_number' then watch.serial_number
        when 'dial_color' then watch.dial_color when 'case_material' then watch.case_material
        when 'movement_type' then watch.movement_type when 'caliber' then watch.caliber end is not null)
   or (cf.label = 'purchase_price' and watch.purchase_price is not null)
   or (cf.label = 'lug_width' and watch.lug_width is not null)
   or (cf.label = 'purchase_date' and watch.purchase_date is not null);

-- Relink photos (reuse watch-photos bucket; storage objects keep their paths).
insert into public.item_photos (id, item_id, path, filename, is_cover, created_at)
select id, watch_id, path, filename, is_cover, created_at from public.watch_photos;

update public.journal_entries je set item_id = je.watch_id;
update public.blog_posts bp set item_id = bp.watch_id;

-- Migrate access for any existing non-owner members and invites to all seeded categories.
update public.members set role = 'member' where role in ('editor','viewer');
insert into public.member_categories (user_id, category_id, role)
select m.user_id, c.id, 'editor' from public.members m cross join public.categories c
where m.role = 'member';  -- NOTE: prior granular role is lost; prod has only the owner. See plan note.

insert into public.invite_categories (email, category_id, role)
select i.email, c.id, i.role from public.collection_invites i cross join public.categories c;

-- Drop legacy columns/tables.
alter table public.journal_entries drop column watch_id;
alter table public.blog_posts drop column watch_id;
alter table public.blog_posts drop column discord_channel_id;
alter table public.collection_invites drop column role;
drop table public.watch_photos;
drop table public.watches;

-- Grants (clear Data API defaults, grant app operations).
revoke all on public.categories, public.category_fields, public.items, public.item_values,
  public.item_photos, public.member_categories, public.invite_categories from public, anon, authenticated;
grant select on public.categories to authenticated;
grant insert, update (name, icon_path, position), delete on public.categories to authenticated;
grant select on public.category_fields to authenticated;
grant insert, update (label, field_type, options, position, required), delete on public.category_fields to authenticated;
grant select, insert, update (title, category_id), delete on public.items to authenticated;
grant select, insert, update (value_text, value_number, value_date, value_bool, value_currency), delete on public.item_values to authenticated;
grant select, insert, update (path, filename), delete on public.item_photos to authenticated;
grant select, insert, update (role), delete on public.member_categories to authenticated;
grant select, insert, update (role), delete on public.invite_categories to authenticated;

-- Access helpers.
create or replace function watch_inventory_private.is_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()) and role = 'owner');
$$;

create or replace function watch_inventory_private.category_role(cat uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case when watch_inventory_private.is_owner() then 'owner'
    else (select role from public.member_categories where user_id = (select auth.uid()) and category_id = cat) end;
$$;

create or replace function watch_inventory_private.can_view(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) in ('owner','editor','viewer');
$$;

create or replace function watch_inventory_private.can_edit(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) in ('owner','editor');
$$;

create or replace function watch_inventory_private.item_category(item uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select category_id from public.items where id = item;
$$;

revoke all on function watch_inventory_private.is_owner(), watch_inventory_private.category_role(uuid),
  watch_inventory_private.can_view(uuid), watch_inventory_private.can_edit(uuid), watch_inventory_private.item_category(uuid)
  from public, anon, authenticated;
grant execute on function watch_inventory_private.is_owner(), watch_inventory_private.category_role(uuid),
  watch_inventory_private.can_view(uuid), watch_inventory_private.can_edit(uuid), watch_inventory_private.item_category(uuid)
  to authenticated;

-- RLS.
alter table public.categories enable row level security;
alter table public.category_fields enable row level security;
alter table public.items enable row level security;
alter table public.item_values enable row level security;
alter table public.item_photos enable row level security;
alter table public.member_categories enable row level security;
alter table public.invite_categories enable row level security;

create policy categories_view on public.categories for select to authenticated
  using ((select watch_inventory_private.is_owner()) or exists (
    select 1 from public.member_categories mc where mc.user_id = (select auth.uid()) and mc.category_id = id));
create policy categories_owner on public.categories for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));

create policy fields_view on public.category_fields for select to authenticated
  using ((select watch_inventory_private.can_view(category_id)));
create policy fields_owner on public.category_fields for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));

create policy items_view on public.items for select to authenticated
  using ((select watch_inventory_private.can_view(category_id)));
create policy items_edit on public.items for insert to authenticated
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy items_update on public.items for update to authenticated
  using ((select watch_inventory_private.can_edit(category_id)))
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy items_delete on public.items for delete to authenticated
  using ((select watch_inventory_private.can_edit(category_id)));

create policy values_view on public.item_values for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy values_edit on public.item_values for all to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));

create policy photos_view on public.item_photos for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy photos_edit on public.item_photos for all to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));

create policy journal_read on public.journal_entries for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy journal_write on public.journal_entries for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id)))
    and author_id = (select auth.uid()) and author_email = (select auth.jwt() ->> 'email'));

create policy member_categories_owner on public.member_categories for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));
create policy invite_categories_owner on public.invite_categories for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));

-- Rebuild published blog view (drop discord_channel_id).
drop view if exists public.published_blog_posts;
create view public.published_blog_posts with (security_barrier = true) as
  select id, slug, title, body, published_at, discussion_enabled, image_path
  from public.blog_posts where published_at <= now();
revoke all on public.published_blog_posts from public, anon, authenticated;
grant select on public.published_blog_posts to anon, authenticated;

-- Update claim_collection_invite: create member + copy grants.
create or replace function public.claim_collection_invite()
returns text language plpgsql security definer set search_path = '' as $$
declare caller_id uuid := auth.uid(); verified_email text; has_access boolean;
begin
  if exists (select 1 from public.members where user_id = caller_id) then
    return case when exists (select 1 from public.members where user_id = caller_id and role = 'owner') then 'owner'
      when exists (select 1 from public.member_categories where user_id = caller_id) then 'member' else null end;
  end if;
  select lower(email) into verified_email from auth.users
    where id = caller_id and email_confirmed_at is not null and lower(email) = lower(auth.jwt() ->> 'email');
  if verified_email is null then return null; end if;
  if exists (select 1 from public.collection_invites where email = verified_email) then
    insert into public.members (user_id, email, role) values (caller_id, verified_email, 'member')
      on conflict (user_id) do nothing;
    insert into public.member_categories (user_id, category_id, role)
      select caller_id, category_id, role from public.invite_categories where email = verified_email
      on conflict (user_id, category_id) do nothing;
    delete from public.collection_invites where email = verified_email;
    return 'member';
  end if;
  return case when exists (select 1 from public.member_categories where user_id = caller_id) then 'member' else null end;
end;
$$;

-- Storage: category icons bucket; item photos keep the watch-photos bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('category-icons','category-icons', false, 5242880,
  array['image/png','image/jpeg','image/webp','image/svg+xml','image/avif']);

-- Replace watch-photos storage policies with item-based policies (same bucket id 'watch-photos').
drop policy if exists watch_objects_read on storage.objects;
drop policy if exists watch_objects_upload on storage.objects;
drop policy if exists watch_objects_edit on storage.objects;
drop policy if exists watch_objects_delete on storage.objects;

create policy item_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'watch-photos' and exists (
    select 1 from public.item_photos p where p.path = name
      and (select watch_inventory_private.can_view(watch_inventory_private.item_category(p.item_id)))));
create policy item_objects_write on storage.objects for all to authenticated
  using (bucket_id = 'watch-photos' and exists (
    select 1 from public.item_photos p where p.path = name
      and (select watch_inventory_private.can_edit(watch_inventory_private.item_category(p.item_id)))))
  with check (bucket_id = 'watch-photos');

create policy icon_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'category-icons' and exists (
    select 1 from public.categories c where c.icon_path = name
      and ((select watch_inventory_private.is_owner()) or exists (
        select 1 from public.member_categories mc where mc.user_id = (select auth.uid()) and mc.category_id = c.id))));
create policy icon_objects_owner on storage.objects for all to authenticated
  using (bucket_id = 'category-icons' and (select watch_inventory_private.is_owner()))
  with check (bucket_id = 'category-icons' and (select watch_inventory_private.is_owner()));
```

> Plan note: item uploads currently write to a temp path before an `item_photos` row exists. The existing watch upload uses a "draft" path isolation (see `lib/media.ts`); the new `item_objects_write` policy must allow the editor's own draft objects. Carry over the exact draft-isolation predicate from the old `watch_objects_upload` policy (check the deployed policy text) when implementing, rather than the simplified `with check (bucket_id='watch-photos')` above. Verify against `lib/media.ts` upload flow in Task 7.

- [ ] **Step 2: Extend permission tests**

In `supabase/tests/permissions.test.sql`, add cases (pgTAP/style already used there — match the file's existing harness): seed two categories, a member with Editor on cat A and Viewer on cat B and no grant on cat C; assert the member can insert an item in A, cannot insert in B, can select items in A and B, cannot select items in C.

- [ ] **Step 3: Apply + test locally**

Run: `supabase db reset` (local stack) then `supabase test db`.
Expected: migration applies; permission tests pass.

- [ ] **Step 4: Commit** — message:
```
feat(DB): add categories, generic items, per-category grants

Replace the watches table with categories, owner-defined category
fields, generic items and item_values, per-category member/invite
grants, and item-based photos/journal/blog. Rebuild RLS around
per-category access helpers and migrate existing watch data.
```

---

## Task 2: Model types + field value validation

**Files:**
- Modify: `lib/model.ts`
- Test: `test/inventory.test.ts`

**Interfaces:**
- Produces:
  - Types `Category {id,name,icon_path,position}`, `CategoryField {id,category_id,label,field_type,options,position,required}`, `FieldType = 'text'|'number'|'date'|'money'|'boolean'|'select'`, `Item {id,category_id,title,created_at}`, `ItemValue {item_id,field_id,value_text,value_number,value_date,value_bool,value_currency}`, `Grant {category_id,role:'editor'|'viewer'}`.
  - `fieldValueFromForm(field: CategoryField, form: FormData): Partial<ItemValue>` — parses+validates one field's submitted value into the typed columns, throwing `InputError` on bad input; empty optional → all-null.
  - `displayFieldValue(field, value): string` — renders a stored value for display.
  - Keep `escape`, `value`, `uuid`, `canEdit` removed/relocated per Task 3. Remove `watchValues`, `discordId` (gone), `purchaseLabel` generalized into `displayFieldValue` for money.

- [ ] **Step 1: Write failing tests**

```ts
test('money field parses amount + currency, rejects bad input', async () => {
  const { fieldValueFromForm } = await import('../lib/model.ts');
  const field = { id: 'f1', category_id: 'c', label: 'purchase_price', field_type: 'money', options: null, position: 0, required: false } as const;
  const form = new FormData(); form.set('f1', '1200.50'); form.set('f1_currency', 'usd');
  assert.deepEqual(fieldValueFromForm(field as any, form), { field_id: 'f1', value_number: '1200.50', value_currency: 'USD' });
  const bad = new FormData(); bad.set('f1', '-1'); bad.set('f1_currency', 'USD');
  assert.throws(() => fieldValueFromForm(field as any, bad));
});

test('number/date/select validate; required empty throws', async () => {
  const { fieldValueFromForm } = await import('../lib/model.ts');
  const num = { id: 'n', label: 'size', field_type: 'number', options: null, required: true } as any;
  assert.throws(() => fieldValueFromForm(num, new FormData()));
  const d = { id: 'd', label: 'purchase_date', field_type: 'date', options: null, required: false } as any;
  const f = new FormData(); f.set('d', '2026-13-40');
  assert.throws(() => fieldValueFromForm(d, f));
  const sel = { id: 's', label: 'metal', field_type: 'select', options: ['Gold','Silver'], required: false } as any;
  const bad = new FormData(); bad.set('s', 'Platinum');
  assert.throws(() => fieldValueFromForm(sel, bad));
});
```

- [ ] **Step 2: Run, verify fail** — `npm test` → FAIL (`fieldValueFromForm` not defined).

- [ ] **Step 3: Implement** in `lib/model.ts`:

```ts
export type FieldType = 'text' | 'number' | 'date' | 'money' | 'boolean' | 'select';
export type Category = { id: string; name: string; icon_path: string | null; position: number };
export type CategoryField = { id: string; category_id: string; label: string; field_type: FieldType; options: string[] | null; position: number; required: boolean };
export type Item = { id: string; category_id: string; title: string; created_at: string };
export type ItemValue = { item_id?: string; field_id: string; value_text?: string | null; value_number?: string | null; value_date?: string | null; value_bool?: boolean | null; value_currency?: string | null };
export type Grant = { category_id: string; role: 'editor' | 'viewer' };

export function fieldValueFromForm(field: CategoryField, form: FormData): ItemValue {
  const raw = value(form, field.id, 10000);
  const base: ItemValue = { field_id: field.id };
  if (!raw && field.field_type !== 'boolean') {
    if (field.required) throw new InputError(`Enter ${field.label}.`);
    return base;
  }
  switch (field.field_type) {
    case 'text': return { ...base, value_text: raw };
    case 'number':
      if (!/^\d{1,12}(\.\d{1,4})?$/.test(raw)) throw new InputError(`${field.label} must be a number.`);
      return { ...base, value_number: raw };
    case 'date': {
      const date = new Date(raw);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(+date) || date.toISOString().slice(0, 10) !== raw)
        throw new InputError(`${field.label} must be a valid date.`);
      return { ...base, value_date: raw };
    }
    case 'money': {
      const currency = value(form, `${field.id}_currency`, 3).toUpperCase();
      if (!/^\d{1,10}(\.\d{1,2})?$/.test(raw) || !/^[A-Z]{3}$/.test(currency))
        throw new InputError(`${field.label} needs an amount and a three-letter currency.`);
      return { ...base, value_number: raw, value_currency: currency };
    }
    case 'boolean': return { ...base, value_bool: form.has(field.id) };
    case 'select':
      if (!field.options?.includes(raw)) throw new InputError(`Choose a valid ${field.label}.`);
      return { ...base, value_text: raw };
  }
}

export function displayFieldValue(field: CategoryField, v: ItemValue | undefined): string {
  if (!v) return '';
  switch (field.field_type) {
    case 'money': return v.value_number == null ? '' : new Intl.NumberFormat('en-US', { style: 'currency', currency: v.value_currency || 'USD', currencyDisplay: 'code' }).format(Number(v.value_number));
    case 'number': return v.value_number ?? '';
    case 'date': return v.value_date ? dateLabel(v.value_date) : '';
    case 'boolean': return v.value_bool ? 'Yes' : 'No';
    default: return v.value_text ?? '';
  }
}
```

Remove `watchValues`, `discordId`, `purchaseLabel`, and `Watch`/`Photo`/`Entry` watch-specific types that are now replaced (keep `Entry` for journal; keep `escape`, `value`, `uuid`, `dateLabel`). Fix resulting type errors in callers in later tasks.

- [ ] **Step 4: Run tests** — `npm test` → PASS for the new cases (other modules may not yet compile; run `node --test test/inventory.test.ts` to isolate until Task 5 compiles).

- [ ] **Step 5: Commit** — message:
```
feat(Model): add category/item types and field value parsing
```

---

## Task 3: Member access (role + per-category grants)

**Files:**
- Modify: `lib/http.ts`
- Test: `test/inventory.test.ts`

**Interfaces:**
- Produces:
  - `Member = { user_id: string; email: string; role: 'owner' | 'member'; access: Record<string, 'editor' | 'viewer'> }` (access maps category_id → role; empty for owner, who is unlimited).
  - `canView(member: Member, categoryId: string): boolean`, `canEdit(member: Member, categoryId: string): boolean` (owner → always true).
  - `currentMember(db)` loads the member row and, for non-owners, their `member_categories` into `access`.
  - `requireOwner`, `requireMember` unchanged in spirit.

- [ ] **Step 1: Failing test** for pure helpers:
```ts
test('canView/canEdit respect owner and per-category grants', async () => {
  const { canView, canEdit } = await import('../lib/http.ts');
  const owner = { user_id: 'o', email: 'o', role: 'owner', access: {} } as any;
  const m = { user_id: 'm', email: 'm', role: 'member', access: { A: 'editor', B: 'viewer' } } as any;
  assert.equal(canEdit(owner, 'anything'), true);
  assert.equal(canEdit(m, 'A'), true);
  assert.equal(canEdit(m, 'B'), false);
  assert.equal(canView(m, 'B'), true);
  assert.equal(canView(m, 'C'), false);
});
```

- [ ] **Step 2: Run, verify fail.**

- [ ] **Step 3: Implement** in `lib/http.ts`: add the `Member` type, `canView`/`canEdit`, and extend `currentMember` to fetch grants:
```ts
export const canView = (m: Member, cat: string) => m.role === 'owner' || m.access[cat] === 'editor' || m.access[cat] === 'viewer';
export const canEdit = (m: Member, cat: string) => m.role === 'owner' || m.access[cat] === 'editor';
```
In `currentMember`, after loading the member row, if role !== 'owner' load `member_categories` (`select category_id, role`) and build `access`. Owner gets `access = {}`.

- [ ] **Step 4: Run tests** — PASS.
- [ ] **Step 5: Commit** — `feat(Access): resolve member access per category`.

---

## Task 4: Category + field management (owner)

**Files:** Create `lib/categories.ts`; Modify `lib/views.ts` (category manage views), `app/[[...path]]/route.ts` (wire `/categories`).

**Interfaces:**
- Produces: `categoriesGet(db, member, parts, url)`, `categoriesPost(db, member, parts, form)`; views `categoryManage(categories)`, `categoryForm(category?, fields?)`.
- Consumes: `requireOwner`, model types, `fieldValueFromForm` not needed here (schema editing, not values).

Deliverable: owner can list categories, create/rename/reorder/delete a category, upload its icon, and add/remove/reorder its fields (label, type, options, required). TDD: unit-test the form parsing for a field definition (label required, type in the allowed set, select requires ≥1 option). Full CRUD code modeled on `lib/sharing.ts` + `lib/blog.ts` patterns (owner-guarded, `ensure()` around queries, redirect with `?message=`). Icon upload reuses the Task 7 upload path with kind `category-icon`.

Commit: `feat(Categories): owner category and field management`.

---

## Task 5: Generic items (chooser, list, detail, form, save, journal)

**Files:** Rewrite `lib/collection.ts`; Modify `lib/views.ts`, `app/[[...path]]/route.ts`.

**Interfaces:**
- Produces: `chooser(db, member)` → category grid; `categoryList(db, member, categoryId, params)` → items gallery+table; `itemGet(db, member, categoryId, id, mode, url)`; `itemPost(db, member, categoryId, id, action, form)`; `itemJournal(...)`.
- Consumes: `canView`/`canEdit`, model `fieldValueFromForm`/`displayFieldValue`, `CategoryField`, `Item`, `ItemValue`.

Deliverable and approach:
- `chooser`: `select * from categories order by position`; RLS already filters to viewable categories; render icon (`/icon/<category-id>` media route) + name linking to `/c/<id>`. Owner sees "Manage categories".
- `categoryList`: load the category's fields; load items (`items` where category_id, with search over title; sortable by a chosen field via a join to `item_values` ordered by the matching typed column) and their values + cover photos; render gallery cards (title + cover) and a table with a column per field using `displayFieldValue`. Generalize the existing `browse`/`collection` pagination + facets: facets become "fields of type text/select for this category".
- `itemGet`/form: generate inputs from `category_fields` (one input per field via `field_type`; money = amount + currency inputs named `<id>` and `<id>_currency`; boolean = checkbox; select = dropdown). Include a required `title` input. Guard create/edit with `canEdit(member, categoryId)`.
- `itemPost`: validate title + each field via `fieldValueFromForm`; upsert `items` row then replace `item_values` rows (delete-then-insert the non-empty values in a batch). Delete item guarded by `canEdit`.
- Journal: same as today but keyed by `item_id`.

TDD: unit-test an item-save helper that, given a category's fields + a FormData, returns `{ title, values: ItemValue[] }` and throws on invalid/missing required. Put that pure helper in `lib/model.ts` (e.g. `itemFromForm(fields, form)`) and test it; the DB write stays a thin wrapper.

Commit: `feat(Items): generic category items, lists, detail, journal`.

---

## Task 6: Views generalization

**Files:** Modify `lib/views.ts`.

Deliverable: replace `collection`, `watchDetail`, `watchForm`, `watchJournal`, `FilterOptions` with generic equivalents used by Tasks 4/5 (`chooser`, `categoryGrid`, `itemList`, `itemDetail`, `itemForm`, `fieldInput`). Keep the page shell, `issuePage`, `sharing` (updated in Task 8), blog views (Task 9), `photoUpload`, `option`, `notice`. `fieldInput(field, value?)` renders the correct control per `field_type`. No new tests (view strings covered via Task 5 helper tests + existing escape test); add one test that `itemForm` renders a `required` attribute for required fields and a currency input for money fields.

Commit: `feat(Views): generic category and item rendering`.

---

## Task 7: Media — item photos, category icons, export

**Files:** Modify `lib/media.ts`, `app/[[...path]]/route.ts`.

**Interfaces:**
- `upload(db, member, kind, id, form)` gains `kind: 'item' | 'blog' | 'category-icon'`. Item photos write to the `watch-photos` bucket (unchanged bucket id) under an item-scoped path; category icons write to `category-icons` and set `categories.icon_path`.
- `photoGet(db, member, id, photoId)` → item photo (table `item_photos`). Add `iconGet(db, member, categoryId)` serving the category icon from `category-icons`.
- `exportCollection(db, member)` → ZIP across all viewable categories, grouped by category folder, each item a row in a per-category CSV/JSON plus its photos.

Deliverable: carry over the existing draft-path isolation and signed-URL/download logic; only the table names, bucket routing, and export grouping change. Update the Task 1 `item_objects_write` policy to match the real draft predicate from the old `watch_objects_upload` policy.

TDD: the media layer is mostly external I/O (storage) — not unit-testable without the stack. Add a small pure test for the export grouping function (given items+values+categories, produces the expected folder/row structure). State explicitly that upload/download are covered by the local manual/permission checks, not unit tests.

Commit: `feat(Media): item photos, category icons, multi-category export`.

---

## Task 8: Sharing — per-category role matrix

**Files:** Modify `lib/sharing.ts`, `lib/views.ts`.

**Interfaces:**
- `sharingGet` loads members (+ their `member_categories`), invites (+ `invite_categories`), and all categories; renders a matrix (rows = people, columns = categories, cell = None/Viewer/Editor).
- `sharingPost`: invite creates a `collection_invites` row + `invite_categories` rows from the submitted matrix (at least one non-None); member update replaces that member's `member_categories`; revoke deletes member + grants; cancel deletes invite + grants. Reject a submission with zero grants.

TDD: pure helper `grantsFromForm(categories, form): Grant[]` parsing the matrix (fields named `role_<categoryId>` with value `editor|viewer|none`), returning only non-none grants, throwing if empty. Unit-test it.

Commit: `feat(Sharing): per-category role grants for invites and members`.

---

## Task 9: Blog — associated item

**Files:** Modify `lib/blog.ts`, `lib/views.ts`.

Deliverable: the editor's "Associated watch" select becomes "Associated item" listing items across all categories the owner can see (`items` join `categories`, labelled `"<category>: <title>"`), writing `item_id`. `publicFields` and `published_blog_posts` already drop `discord_channel_id` (Task 1). Public blog behavior unchanged.

TDD: none beyond existing (thin DB glue); verify via `npm run build` + the existing escape test.

Commit: `feat(Blog): associate posts with items across categories`.

---

## Task 10: Routing

**Files:** Modify `app/[[...path]]/route.ts`.

Deliverable: update the GET/POST dispatchers:
- GET: `/` → `chooser`; `/c/<cat>` → `categoryList`; `/c/<cat>/<item|new>[/edit]` → `itemGet`; `/categories[...]` → `categoriesGet`; `/icon/<cat>` → `iconGet`; keep `/blog`, `/sharing`, `/export`, `/media/...`.
- POST: `/c/<cat>/<item|new>[/action]`, item photo upload/photos actions, `/categories[...]` → `categoriesPost`, `/sharing` matrix, blog unchanged.
Use the existing `uuid()` guards and `HttpError(404)` fallbacks. Match the current dispatch style exactly.

TDD: routing is glue; verify with `npm run build` and a manual pass. Add no unit test.

Commit: `feat(Routes): dispatch category, item, icon, and sharing routes`.

---

## Task 11: Client, docs, final verification

**Files:** Modify `public/site.js`, `.env.example` (no change needed — no new vars), `README.md`, `HANDOFF.md`.

Deliverable: generalize any `watch`-named hooks in `site.js` (photo upload form still works for items; the `set_watch_cover` RPC → rename to `set_item_cover` in the migration/Task 1 if used by site.js — check and reconcile). Update README feature description (watches → multi-category) and HANDOFF.

Steps:
- [ ] Run `npm run check` → clean.
- [ ] Run `npm test` → all pass.
- [ ] Run `npm run build` → success.
- [ ] Update README + HANDOFF.
- [ ] Commit — `docs: describe multi-category collection; chore: client cleanup`.

> Reconcile note: Task 1 renames `set_watch_cover(uuid)` → `set_item_cover(uuid)` operating on `item_photos`. Add that function to the Task 1 migration (same body, `item_photos` table, `can_edit(item_category(...))` guard) and update its caller in `lib/media.ts`/`site.js`.

---

## Self-review notes

- Spec coverage: categories+icons (T1,4,7), owner-defined fields (T1,2,4), landing chooser (T5,6,10), generic items/values (T1,2,5,6), per-category role invites+members (T1,8), watches→Watches migration (T1), blog/export generalization (T7,9), testing (T1-8). Covered.
- Deferred spec decisions resolved: editors may delete within granted category (T1 `items_delete` uses `can_edit`); item photos reuse the `watch-photos` bucket (T1,7); item detail URL is `/c/<cat>/<item>` (T10).
- Known reconcile items flagged inline: storage upload draft predicate (T1/T7), `set_watch_cover`→`set_item_cover` (T1/T11). Resolve against deployed policy/function text when implementing Task 1.
```
