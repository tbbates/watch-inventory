-- Multi-category collection: categories, owner-defined fields, generic items,
-- per-category grants. Replaces the watches-only model. See
-- docs/superpowers/specs/2026-12-07-jewelry-categories-design.md.

-- 1. New tables.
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
  field_type text not null check (field_type in ('text', 'number', 'date', 'money', 'boolean', 'select')),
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

create table public.member_categories (
  user_id uuid not null references auth.users (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  primary key (user_id, category_id)
);

create table public.invite_categories (
  email text not null references public.collection_invites (email) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  primary key (email, category_id)
);

-- 2. journal + blog switch to items.
alter table public.journal_entries add column item_id uuid references public.items (id) on delete cascade;
alter table public.blog_posts add column item_id uuid references public.items (id) on delete set null;

-- 3. members.role: drop the old check now; add the owner|member check in step 6,
-- after existing editor/viewer rows are converted (so the check validates cleanly).
alter table public.members drop constraint members_role_check;

-- 4. Seed categories and fields.
insert into public.categories (name, position) values
  ('Watches', 0), ('Rings', 1), ('Bracelets', 2), ('Necklaces', 3), ('Earrings', 4);

insert into public.category_fields (category_id, label, field_type, position, required)
select c.id, f.label, f.field_type, f.position, false
from public.categories c
join (values
  ('manufacturer', 'text', 0), ('model', 'text', 1), ('reference', 'text', 2),
  ('serial_number', 'text', 3), ('purchase_date', 'date', 4), ('purchase_price', 'money', 5),
  ('dial_color', 'text', 6), ('case_material', 'text', 7), ('movement_type', 'text', 8),
  ('caliber', 'text', 9), ('lug_width', 'number', 10)
) as f(label, field_type, position) on c.name = 'Watches';

insert into public.category_fields (category_id, label, field_type, position, required)
select c.id, f.label, f.field_type, f.position, false
from public.categories c
join (values
  ('size', 'number', 0), ('stone_type', 'text', 1), ('stone_size', 'text', 2),
  ('manufacturer', 'text', 3), ('model', 'text', 4), ('reference', 'text', 5),
  ('serial_number', 'text', 6), ('purchase_date', 'date', 7), ('purchase_price', 'money', 8)
) as f(label, field_type, position) on c.name in ('Rings', 'Bracelets', 'Necklaces', 'Earrings');

-- 5. Migrate watch rows into items (keep ids so photos/journal/blog relink by id).
insert into public.items (id, category_id, title, created_at)
select watch.id, (select id from public.categories where name = 'Watches'),
  coalesce(nullif(trim(coalesce(watch.manufacturer, '') || ' ' || coalesce(watch.model, '')), ''), 'Untitled'),
  watch.created_at
from public.watches watch;

insert into public.item_values (item_id, field_id, value_text, value_number, value_date, value_currency)
select watch.id, cf.id,
  case when cf.field_type = 'text' then case cf.label
    when 'manufacturer' then watch.manufacturer when 'model' then watch.model
    when 'reference' then watch.reference when 'serial_number' then watch.serial_number
    when 'dial_color' then watch.dial_color when 'case_material' then watch.case_material
    when 'movement_type' then watch.movement_type when 'caliber' then watch.caliber end end,
  case when cf.label = 'purchase_price' then watch.purchase_price
       when cf.label = 'lug_width' then watch.lug_width end,
  case when cf.label = 'purchase_date' then watch.purchase_date end,
  case when cf.label = 'purchase_price' then watch.currency end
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

insert into public.item_photos (id, item_id, path, filename, is_cover, created_at)
select id, watch_id, path, filename, is_cover, created_at from public.watch_photos;

update public.journal_entries set item_id = watch_id;
update public.blog_posts set item_id = watch_id;

-- 6. Migrate access. Existing non-owner members and invites get all seeded
-- categories at their prior role. Production has only the owner, so no grants
-- are created there; the owner is unaffected.
insert into public.member_categories (user_id, category_id, role)
select m.user_id, c.id, m.role from public.members m cross join public.categories c
where m.role in ('editor', 'viewer');
update public.members set role = 'member' where role in ('editor', 'viewer');
alter table public.members add constraint members_role_check check (role in ('owner', 'member'));

insert into public.invite_categories (email, category_id, role)
select i.email, c.id, i.role from public.collection_invites i cross join public.categories c;

-- 7. Drop old policies that reference the watches-era collection_role() helper
-- on tables that survive, so the helper can be dropped.
drop policy members_read on public.members;
drop policy members_change_role on public.members;
drop policy members_revoke on public.members;
drop policy invites_owner on public.collection_invites;
drop policy blog_posts_owner on public.blog_posts;
drop policy journal_read on public.journal_entries;
drop policy journal_write on public.journal_entries;
drop policy watch_objects_read on storage.objects;
drop policy watch_objects_upload on storage.objects;
drop policy watch_objects_edit on storage.objects;
drop policy watch_objects_delete on storage.objects;
-- Blog storage policies depend on the published view (which depends on
-- discord_channel_id) and on collection_role(); drop them before those objects.
drop policy blog_objects_published on storage.objects;
drop policy blog_objects_owner on storage.objects;
drop view if exists public.published_blog_posts;

-- 8. Drop legacy columns, tables, and functions.
alter table public.journal_entries drop column watch_id;
alter table public.blog_posts drop column watch_id;
alter table public.blog_posts drop column discord_channel_id;
alter table public.collection_invites drop column role;
drop table public.watch_photos;
drop table public.watches;
drop function public.set_watch_cover(uuid);
drop function watch_inventory_private.collection_role();

-- 9. Access helpers.
create function watch_inventory_private.is_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()) and role = 'owner');
$$;

create function watch_inventory_private.category_role(cat uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case when watch_inventory_private.is_owner() then 'owner'
    else (select role from public.member_categories where user_id = (select auth.uid()) and category_id = cat) end;
$$;

create function watch_inventory_private.can_view(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) in ('owner', 'editor', 'viewer');
$$;

create function watch_inventory_private.can_edit(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) in ('owner', 'editor');
$$;

create function watch_inventory_private.item_category(item uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select category_id from public.items where id = item;
$$;

create function public.set_item_cover(photo_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare target_item uuid; cat uuid;
begin
  select ip.item_id, i.category_id into target_item, cat
  from public.item_photos ip join public.items i on i.id = ip.item_id
  where ip.id = photo_id for no key update of i;
  if not found then raise no_data_found using message = 'Item photo not found'; end if;
  if not watch_inventory_private.can_edit(cat) then
    raise insufficient_privilege using message = 'Only owners and editors can set a cover';
  end if;
  perform 1 from public.item_photos where id = photo_id for update;
  update public.item_photos set is_cover = false where item_id = target_item and is_cover and id <> photo_id;
  update public.item_photos set is_cover = true where id = photo_id and not is_cover;
end;
$$;

revoke all on function watch_inventory_private.is_owner(), watch_inventory_private.category_role(uuid),
  watch_inventory_private.can_view(uuid), watch_inventory_private.can_edit(uuid),
  watch_inventory_private.item_category(uuid), public.set_item_cover(uuid) from public, anon, authenticated;
grant execute on function watch_inventory_private.is_owner(), watch_inventory_private.category_role(uuid),
  watch_inventory_private.can_view(uuid), watch_inventory_private.can_edit(uuid),
  watch_inventory_private.item_category(uuid), public.set_item_cover(uuid) to authenticated;

-- 10. Clear Data API defaults and grant app operations on new tables.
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

-- 11. RLS.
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
create policy items_create on public.items for insert to authenticated
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy items_update on public.items for update to authenticated
  using ((select watch_inventory_private.can_edit(category_id)))
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy items_delete on public.items for delete to authenticated
  using ((select watch_inventory_private.can_edit(category_id)));

create policy values_view on public.item_values for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy values_write on public.item_values for all to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));

create policy journal_read on public.journal_entries for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy journal_write on public.journal_entries for insert to authenticated
  with check (
    (select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id)))
    and author_id = (select auth.uid()) and author_email = (select auth.jwt() ->> 'email'));

create policy blog_posts_owner on public.blog_posts for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));

create policy members_read on public.members for select to authenticated
  using (user_id = (select auth.uid()) or (select watch_inventory_private.is_owner()));
create policy members_revoke on public.members for delete to authenticated
  using (role <> 'owner' and (select watch_inventory_private.is_owner()));

create policy invites_owner on public.collection_invites for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));

create policy member_categories_owner on public.member_categories for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));
create policy invite_categories_owner on public.invite_categories for all to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));

-- 12. Rebuild the published blog view without discord_channel_id (dropped in step 7).
drop view if exists public.published_blog_posts;
create view public.published_blog_posts with (security_barrier = true) as
  select id, slug, title, body, published_at, discussion_enabled, image_path
  from public.blog_posts where published_at <= now();
revoke all on public.published_blog_posts from public, anon, authenticated;
grant select on public.published_blog_posts to anon, authenticated;

-- 13. Invite claim: create member and copy per-category grants.
create or replace function public.claim_collection_invite()
returns text language plpgsql security definer set search_path = '' as $$
declare caller_id uuid := auth.uid(); verified_email text;
begin
  if exists (select 1 from public.members where user_id = caller_id) then
    return case
      when exists (select 1 from public.members where user_id = caller_id and role = 'owner') then 'owner'
      when exists (select 1 from public.member_categories where user_id = caller_id) then 'member'
      else null end;
  end if;

  select lower(email) into verified_email from auth.users
  where id = caller_id and email_confirmed_at is not null
    and lower(email) = lower(auth.jwt() ->> 'email');
  if verified_email is null then return null; end if;

  if exists (select 1 from public.collection_invites where email = verified_email) then
    insert into public.members (user_id, email, role)
    values (caller_id, verified_email, 'member') on conflict (user_id) do nothing;
    insert into public.member_categories (user_id, category_id, role)
    select caller_id, category_id, role from public.invite_categories where email = verified_email
    on conflict (user_id, category_id) do nothing;
    delete from public.collection_invites where email = verified_email;
    return 'member';
  end if;

  return case when exists (select 1 from public.member_categories where user_id = caller_id) then 'member' else null end;
end;
$$;

-- 14. Storage. Item photos keep the existing watch-photos bucket; add an icons bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('category-icons', 'category-icons', false, 5242880,
  array['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml', 'image/avif']);

-- Insert is authorized by the item-id path prefix (the item exists before its
-- photos; the item_photos row is written only after the object lands).
create policy item_objects_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'watch-photos'
    and (select watch_inventory_private.can_edit(watch_inventory_private.item_category(
      nullif(split_part(name, '/', 1), '')::uuid))));

create policy item_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'watch-photos' and exists (
    select 1 from public.item_photos p where p.path = name
      and (select watch_inventory_private.can_view(watch_inventory_private.item_category(p.item_id)))));

create policy item_objects_modify on storage.objects for update to authenticated
  using (bucket_id = 'watch-photos' and exists (
    select 1 from public.item_photos p where p.path = name
      and (select watch_inventory_private.can_edit(watch_inventory_private.item_category(p.item_id)))))
  with check (bucket_id = 'watch-photos');

create policy item_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'watch-photos' and exists (
    select 1 from public.item_photos p where p.path = name
      and (select watch_inventory_private.can_edit(watch_inventory_private.item_category(p.item_id)))));

create policy icon_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'category-icons' and exists (
    select 1 from public.categories c where c.icon_path = name
      and ((select watch_inventory_private.is_owner()) or exists (
        select 1 from public.member_categories mc where mc.user_id = (select auth.uid()) and mc.category_id = c.id))));
create policy icon_objects_owner on storage.objects for all to authenticated
  using (bucket_id = 'category-icons' and (select watch_inventory_private.is_owner()))
  with check (bucket_id = 'category-icons' and (select watch_inventory_private.is_owner()));

-- Recreate the blog-photos storage policies dropped in step 7, now using is_owner().
create policy blog_objects_published on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'blog-photos'
    and (select current_setting('storage.operation', true)) in (
      'storage.object.get_authenticated', 'object.get_authenticated'
    )
    and exists (
      select 1 from public.published_blog_posts where image_path = storage.objects.name
    )
  );
create policy blog_objects_owner on storage.objects for all to authenticated
  using (bucket_id = 'blog-photos' and (select watch_inventory_private.is_owner()))
  with check (bucket_id = 'blog-photos' and (select watch_inventory_private.is_owner()));
