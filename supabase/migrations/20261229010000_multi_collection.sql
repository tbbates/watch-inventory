-- Multi-collection: every account owns the categories it creates. Items and
-- everything below them already follow their category, so ownership moves
-- from one global owner to each category's owner_id. The current owner keeps
-- every existing category, tag and invite.

-- 1. Session rules (split out of is_owner) and the site Owner check.
-- Browser session: aal2, or no authenticator yet. OAuth token: an approved
-- client whose consent is still active.
create function watch_inventory_private.session_ok()
returns boolean language sql stable security definer set search_path = '' as $$
  select case when (select auth.jwt() ->> 'client_id') is null then
      (select auth.jwt() ->> 'aal') is not distinct from 'aal2' or not exists (
        select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified')
    else exists (
      select 1 from watch_inventory_private.oauth_approvals a
      join auth.oauth_consents c on c.user_id = a.user_id and c.client_id = a.client_id and c.revoked_at is null
      where a.user_id = (select auth.uid()) and a.client_id::text = (select auth.jwt() ->> 'client_id'))
    end;
$$;

-- Site Owners run the blog and manage accounts. Never null.
create function watch_inventory_private.is_site_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()) and role = 'owner')
    and watch_inventory_private.session_ok();
$$;

drop index public.members_single_owner;

-- 2. Categories belong to an account.
alter table public.categories add column owner_id uuid references auth.users (id) on delete cascade;
update public.categories set owner_id = (select user_id from public.members where role = 'owner');
-- A fresh install has seeded categories but no owner yet; they are empty.
delete from public.categories where owner_id is null;
alter table public.categories alter column owner_id set default auth.uid(), alter column owner_id set not null;
create index categories_owner on public.categories (owner_id);
alter table public.categories drop constraint categories_name_key;
alter table public.categories add constraint categories_owner_name_key unique (owner_id, name);
grant select (owner_id) on public.categories to authenticated;

create or replace function watch_inventory_private.category_role(cat uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.categories c where c.id = cat and c.owner_id = (select auth.uid()))
      then case when watch_inventory_private.session_ok() then 'owner' end
    else (select role from public.member_categories where user_id = (select auth.uid()) and category_id = cat) end;
$$;

-- Never null.
create function watch_inventory_private.owns_category(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) is not distinct from 'owner';
$$;

create function watch_inventory_private.category_owner(cat uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select owner_id from public.categories where id = cat;
$$;

drop policy categories_view on public.categories;
drop policy categories_owner on public.categories;
create policy categories_view on public.categories for select to authenticated
  using ((select watch_inventory_private.can_view(id)));
create policy categories_create on public.categories for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select watch_inventory_private.session_ok()));
create policy categories_update on public.categories for update to authenticated
  using ((select watch_inventory_private.owns_category(id)))
  with check ((select watch_inventory_private.owns_category(id)));
create policy categories_delete on public.categories for delete to authenticated
  using ((select watch_inventory_private.owns_category(id)));

drop policy fields_owner on public.category_fields;
create policy fields_owner on public.category_fields for all to authenticated
  using ((select watch_inventory_private.owns_category(category_id)))
  with check ((select watch_inventory_private.owns_category(category_id)));

drop policy member_categories_owner on public.member_categories;
create policy member_categories_owner on public.member_categories for all to authenticated
  using ((select watch_inventory_private.owns_category(category_id)))
  with check ((select watch_inventory_private.owns_category(category_id)));

-- Icons live at <category id>/<file>.
drop policy icon_objects_owner on storage.objects;
drop policy icon_objects_read on storage.objects;
create policy icon_objects_owner on storage.objects for all to authenticated
  using (bucket_id = 'category-icons' and exists (select 1 from public.categories c
    where c.id::text = (storage.foldername(objects.name))[1] and watch_inventory_private.owns_category(c.id)))
  with check (bucket_id = 'category-icons' and exists (select 1 from public.categories c
    where c.id::text = (storage.foldername(objects.name))[1] and watch_inventory_private.owns_category(c.id)));
create policy icon_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'category-icons' and exists (select 1 from public.categories c
    where c.icon_path = objects.name and watch_inventory_private.can_view(c.id)));

-- 3. Blog stays with site Owners.
drop policy blog_posts_owner on public.blog_posts;
create policy blog_posts_owner on public.blog_posts for all to authenticated
  using ((select watch_inventory_private.is_site_owner()))
  with check ((select watch_inventory_private.is_site_owner()));
drop policy blog_objects_owner on storage.objects;
create policy blog_objects_owner on storage.objects for all to authenticated
  using (bucket_id = 'blog-photos' and (select watch_inventory_private.is_site_owner()))
  with check (bucket_id = 'blog-photos' and (select watch_inventory_private.is_site_owner()));

create or replace function public.set_blog_image(p_post uuid, p_path text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
begin
  if not watch_inventory_private.is_site_owner() then
    raise exception 'Only the owner can set a blog image.' using errcode = '42501';
  end if;
  if p_path !~ ('^' || p_post::text || '/[0-9a-f-]{36}\.(jpg|png|webp|avif|gif)$') then
    raise exception 'That image does not belong to this post.' using errcode = '22023';
  end if;
  select image_path into v_old from public.blog_posts where id = p_post for update;
  if not found then
    raise exception 'No blog post with that id.' using errcode = 'P0002';
  end if;
  update public.blog_posts set image_path = p_path where id = p_post;
  return v_old;
end;
$$;

-- The MCP route checks that a token still has a usable session.
create or replace function public.has_owner_rights()
returns boolean language sql stable security invoker set search_path = '' as $$
  select watch_inventory_private.session_ok();
$$;

-- 4. Tags belong to the owner of the items they label.
alter table public.tags add column owner_id uuid references auth.users (id) on delete cascade;
update public.tags set owner_id = (select user_id from public.members where role = 'owner');
delete from public.tags where owner_id is null;
alter table public.tags alter column owner_id set default auth.uid(), alter column owner_id set not null;
drop index public.tags_name_key;
create unique index tags_owner_name_key on public.tags (owner_id, lower(name));
grant select (owner_id) on public.tags to authenticated;

create function watch_inventory_private.tag_owner(tag uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select owner_id from public.tags where id = tag;
$$;

drop policy tags_view on public.tags;
drop policy tags_owner_update on public.tags;
drop policy tags_owner_delete on public.tags;
create policy tags_view on public.tags for select to authenticated
  using (owner_id = (select auth.uid()) or exists (select 1 from public.item_tags it where it.tag_id = tags.id));
create policy tags_owner_update on public.tags for update to authenticated
  using (owner_id = (select auth.uid()) and (select watch_inventory_private.session_ok()))
  with check (owner_id = (select auth.uid()));
create policy tags_owner_delete on public.tags for delete to authenticated
  using (owner_id = (select auth.uid()) and (select watch_inventory_private.session_ok()));

create policy item_tags_same_owner on public.item_tags as restrictive for insert to authenticated
  with check (watch_inventory_private.tag_owner(tag_id)
    = watch_inventory_private.category_owner(watch_inventory_private.item_category(item_id)));

create or replace function public.add_item_tags(p_item_id uuid, p_names text[])
returns table (tag_id uuid, name text, created boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  n text;
  v_tag uuid;
  v_new boolean;
  v_owner uuid := watch_inventory_private.category_owner(watch_inventory_private.item_category(p_item_id));
begin
  -- can_edit is null, not false, without a grant.
  if (select watch_inventory_private.can_edit(watch_inventory_private.item_category(p_item_id))) is not true then
    raise exception 'You cannot tag this item.' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_names), 0) > 10 then
    raise exception 'Add at most 10 tags at a time.' using errcode = '22023';
  end if;
  foreach n in array coalesce(p_names, '{}') loop
    n := regexp_replace(btrim(n), '\s+', ' ', 'g');
    if n = '' then continue; end if;
    if length(n) > 40 then
      raise exception 'Keep tags to 40 characters.' using errcode = '22023';
    end if;
    insert into public.tags (name, created_by, owner_id) values (n, auth.uid(), v_owner)
      on conflict (owner_id, lower(name)) do nothing returning id into v_tag;
    v_new := v_tag is not null;
    if not v_new then
      select t.id into v_tag from public.tags t where t.owner_id = v_owner and lower(t.name) = lower(n);
    end if;
    insert into public.item_tags (item_id, tag_id) values (p_item_id, v_tag) on conflict do nothing;
    return query select t.id, t.name, v_new from public.tags t where t.id = v_tag;
  end loop;
end;
$$;

create or replace function public.merge_tags(p_from uuid, p_into uuid)
returns void language plpgsql set search_path = '' as $$
begin
  if p_from = p_into then return; end if;
  if not exists (select 1 from public.tags where id = p_into) then
    raise exception 'Tag not found.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.tags where id = p_into and owner_id = (select auth.uid())) then
    raise exception 'Only the owner can merge tags.' using errcode = '42501';
  end if;
  insert into public.item_tags (item_id, tag_id)
    select item_id, p_into from public.item_tags where tag_id = p_from on conflict do nothing;
  delete from public.tags where id = p_from;
  if not found then
    raise exception 'Only the owner can merge tags.' using errcode = '42501';
  end if;
end;
$$;

-- 5. Invites belong to whoever sent them. Two people may invite the same email.
alter table public.invite_categories drop constraint invite_categories_email_fkey;
alter table public.invite_categories drop constraint invite_categories_pkey;
alter table public.collection_invites drop constraint collection_invites_pkey;
alter table public.collection_invites add column invited_by uuid references auth.users (id) on delete cascade;
alter table public.invite_categories add column invited_by uuid;
update public.collection_invites set invited_by = (select user_id from public.members where role = 'owner');
update public.invite_categories set invited_by = (select user_id from public.members where role = 'owner');
delete from public.invite_categories where invited_by is null;
delete from public.collection_invites where invited_by is null;
alter table public.collection_invites alter column invited_by set default auth.uid(),
  alter column invited_by set not null, add primary key (invited_by, email);
alter table public.invite_categories alter column invited_by set default auth.uid(),
  alter column invited_by set not null, add primary key (invited_by, email, category_id),
  add foreign key (invited_by, email) references public.collection_invites (invited_by, email) on delete cascade;
create index collection_invites_email on public.collection_invites (email);
create index invite_categories_email on public.invite_categories (email);
grant select (invited_by) on public.collection_invites, public.invite_categories to authenticated;

drop policy invites_owner on public.collection_invites;
create policy invites_owner on public.collection_invites for all to authenticated
  using (invited_by = (select auth.uid()) and (select watch_inventory_private.session_ok()))
  with check (invited_by = (select auth.uid()) and (select watch_inventory_private.session_ok()));
drop policy invite_categories_owner on public.invite_categories;
create policy invite_categories_owner on public.invite_categories for all to authenticated
  using (invited_by = (select auth.uid()) and (select watch_inventory_private.owns_category(category_id)))
  with check (invited_by = (select auth.uid()) and (select watch_inventory_private.owns_category(category_id)));

-- 6. Members: everyone signed in has a row. Emails are visible between people
-- who share with each other.
drop policy members_read on public.members;
create policy members_read on public.members for select to authenticated
  using (user_id = (select auth.uid())
    or exists (select 1 from public.member_categories mc join public.categories c on c.id = mc.category_id
      where mc.user_id = members.user_id and c.owner_id = (select auth.uid()))
    or exists (select 1 from public.member_categories mc join public.categories c on c.id = mc.category_id
      where c.owner_id = members.user_id and mc.user_id = (select auth.uid())));
drop policy members_revoke on public.members;
create policy members_revoke on public.members for delete to authenticated
  using (role <> 'owner' and (select watch_inventory_private.is_site_owner()));

-- Every verified account gets a members row and claims every invite for its
-- email. The very first account becomes the site Owner.
create or replace function public.claim_collection_invite()
returns text language plpgsql security definer set search_path = '' as $$
declare caller_id uuid := auth.uid(); verified_email text;
begin
  select lower(email) into verified_email from auth.users
  where id = caller_id and email_confirmed_at is not null
    and lower(email) = lower(auth.jwt() ->> 'email');
  -- Connected apps never claim invitations.
  if verified_email is not null and (auth.jwt() ->> 'client_id') is null then
    insert into public.members (user_id, email, role)
    values (caller_id, verified_email,
      case when exists (select 1 from public.members) then 'member' else 'owner' end)
    on conflict (user_id) do nothing;
    insert into public.member_categories (user_id, category_id, role)
    select caller_id, category_id, role from public.invite_categories where email = verified_email
    on conflict (user_id, category_id) do nothing;
    delete from public.collection_invites where email = verified_email;
  end if;
  return (select role from public.members where user_id = caller_id);
end;
$$;

-- Share some of your categories with an email: an existing account gets access
-- at once ('granted'); anyone else gets an invitation ('invited').
create function public.share_categories(p_email text, p_grants jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_user uuid;
  g record;
begin
  if (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'Share from the site, not from a connected app.' using errcode = '42501';
  end if;
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Enter a valid email address.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_grants) is distinct from 'array' or jsonb_array_length(p_grants) = 0 then
    raise exception 'Grant access to at least one category.' using errcode = '22023';
  end if;
  for g in select * from jsonb_to_recordset(p_grants) as x (category_id uuid, role text) loop
    if not watch_inventory_private.owns_category(g.category_id) then
      raise exception 'You can only share your own categories.' using errcode = '42501';
    end if;
    if g.role is null or g.role not in ('editor', 'auditor', 'viewer') then
      raise exception 'Choose viewer, auditor or editor.' using errcode = '22023';
    end if;
  end loop;

  select id into v_user from auth.users where lower(email) = v_email and email_confirmed_at is not null;
  if v_user = auth.uid() then
    raise exception 'These categories are already yours.' using errcode = '22023';
  end if;
  if v_user is not null then
    insert into public.members (user_id, email, role) values (v_user, v_email, 'member')
      on conflict (user_id) do nothing;
    insert into public.member_categories (user_id, category_id, role)
      select v_user, x.category_id, x.role from jsonb_to_recordset(p_grants) as x (category_id uuid, role text)
      on conflict (user_id, category_id) do update set role = excluded.role;
    return 'granted';
  end if;
  insert into public.collection_invites (invited_by, email) values (auth.uid(), v_email) on conflict do nothing;
  insert into public.invite_categories (invited_by, email, category_id, role)
    select auth.uid(), v_email, x.category_id, x.role from jsonb_to_recordset(p_grants) as x (category_id uuid, role text)
    on conflict (invited_by, email, category_id) do update set role = excluded.role;
  return 'invited';
end;
$$;

revoke all on function watch_inventory_private.session_ok(), watch_inventory_private.is_site_owner(),
  watch_inventory_private.owns_category(uuid), watch_inventory_private.category_owner(uuid),
  watch_inventory_private.tag_owner(uuid), public.share_categories(text, jsonb) from public, anon, authenticated;
grant execute on function watch_inventory_private.session_ok(), watch_inventory_private.is_site_owner(),
  watch_inventory_private.owns_category(uuid), watch_inventory_private.category_owner(uuid),
  watch_inventory_private.tag_owner(uuid), public.share_categories(text, jsonb) to authenticated;

-- 7. Restore replaces the caller's own collection, which must be empty. Owner
-- columns are filled with the caller, so older backups restore too. Only site
-- Owners restore blog posts.
create or replace function public.restore_collection(manifest jsonb, apply boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result jsonb;
  removed text[];
  restored int := 0;
  invited int := 0;
  skipped int := 0;
  g record;
begin
  if (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'Not available to connected apps.' using errcode = '42501';
  end if;
  if (select auth.uid()) is null or not watch_inventory_private.session_ok() then
    raise exception 'Finish two-factor sign-in, then try again.' using errcode = '42501';
  end if;
  if manifest ->> 'version' is distinct from '2' then
    raise exception 'This backup version is not supported.' using errcode = '22023';
  end if;
  -- Your categories with no items are replaced; anything else refuses.
  if exists (select 1 from public.items i join public.categories c on c.id = i.category_id where c.owner_id = (select auth.uid()))
    or exists (select 1 from public.attachments a join public.categories c on c.id = a.category_id where c.owner_id = (select auth.uid()))
    or exists (select 1 from public.collection_invites where invited_by = (select auth.uid()))
    or exists (select 1 from public.member_categories mc join public.categories c on c.id = mc.category_id
      where c.owner_id = (select auth.uid()))
    or (watch_inventory_private.is_site_owner() and exists (select 1 from public.blog_posts)
      and jsonb_array_length(coalesce(manifest -> 'blog_posts', '[]')) > 0) then
    raise exception 'The collection is not empty.' using errcode = '55000';
  end if;
  select coalesce(array_agg(name order by position, name), '{}') into removed from public.categories
    where owner_id = (select auth.uid());

  begin
    delete from public.categories where owner_id = (select auth.uid());
    delete from public.tags where owner_id = (select auth.uid()); -- with no items, every tag is unused
    insert into public.categories select * from jsonb_populate_recordset(null::public.categories,
      (select coalesce(jsonb_agg('{"tracks_accuracy": false}'::jsonb || r || jsonb_build_object('owner_id', auth.uid())), '[]')
       from jsonb_array_elements(coalesce(manifest -> 'categories', '[]')) r));
    insert into public.category_fields select * from jsonb_populate_recordset(null::public.category_fields, manifest -> 'fields');
    -- Older backups have no status or checklist; fill the column defaults under each row.
    insert into public.items select * from jsonb_populate_recordset(null::public.items,
      (select coalesce(jsonb_agg('{"status": "owned", "included": []}'::jsonb || r), '[]')
       from jsonb_array_elements(coalesce(manifest -> 'items', '[]')) r));
    insert into public.tags select * from jsonb_populate_recordset(null::public.tags,
      (select coalesce(jsonb_agg(r || jsonb_build_object('owner_id', auth.uid())), '[]')
       from jsonb_array_elements(coalesce(manifest -> 'tags', '[]')) r));
    insert into public.item_tags select * from jsonb_populate_recordset(null::public.item_tags, manifest -> 'item_tags');
    insert into public.item_parts select * from jsonb_populate_recordset(null::public.item_parts, manifest -> 'item_parts');
    insert into public.item_values select * from jsonb_populate_recordset(null::public.item_values, manifest -> 'values');
    insert into public.item_photos select * from jsonb_populate_recordset(null::public.item_photos, manifest -> 'photos');
    insert into public.wear_log select * from jsonb_populate_recordset(null::public.wear_log, manifest -> 'wear');
    insert into public.accuracy_checks select * from jsonb_populate_recordset(null::public.accuracy_checks, manifest -> 'accuracy');
    insert into public.service_records select * from jsonb_populate_recordset(null::public.service_records, manifest -> 'service');
    insert into public.item_valuations select * from jsonb_populate_recordset(null::public.item_valuations, manifest -> 'valuations');
    insert into public.journal_entries select * from jsonb_populate_recordset(null::public.journal_entries, manifest -> 'journal');
    insert into public.journal_sources select * from jsonb_populate_recordset(null::public.journal_sources, manifest -> 'journal_sources');
    insert into public.attachments select * from jsonb_populate_recordset(null::public.attachments, manifest -> 'attachments');
    if watch_inventory_private.is_site_owner() then
      insert into public.blog_posts select * from jsonb_populate_recordset(null::public.blog_posts, manifest -> 'blog_posts');
    end if;
    insert into public.collection_invites
      select * from jsonb_populate_recordset(null::public.collection_invites,
        (select coalesce(jsonb_agg(r || jsonb_build_object('invited_by', auth.uid())), '[]')
         from jsonb_array_elements(coalesce(manifest -> 'collection_invites', '[]')) r));
    insert into public.invite_categories
      select * from jsonb_populate_recordset(null::public.invite_categories,
        (select coalesce(jsonb_agg(r || jsonb_build_object('invited_by', auth.uid())), '[]')
         from jsonb_array_elements(coalesce(manifest -> 'invite_categories', '[]')) r));

    -- Grants for accounts that still exist come back as grants; others become invites.
    for g in
      select mc.user_id, mc.category_id, mc.role, lower(coalesce(u.email, m.email)) as email, u.id is not null as known
      from jsonb_populate_recordset(null::public.member_categories, manifest -> 'member_categories') mc
      left join jsonb_populate_recordset(null::public.members, manifest -> 'members') m on m.user_id = mc.user_id
      left join auth.users u on u.id = mc.user_id
    loop
      if g.known then
        insert into public.members (user_id, email, role) values (g.user_id, g.email, 'member')
          on conflict (user_id) do nothing;
        insert into public.member_categories (user_id, category_id, role) values (g.user_id, g.category_id, g.role);
        restored := restored + 1;
      elsif g.email is not null then
        insert into public.collection_invites (email) values (g.email) on conflict do nothing;
        insert into public.invite_categories (email, category_id, role) values (g.email, g.category_id, g.role)
          on conflict do nothing;
        invited := invited + 1;
      else
        skipped := skipped + 1;
      end if;
    end loop;

    result := jsonb_build_object(
      'categories', jsonb_array_length(coalesce(manifest -> 'categories', '[]')),
      'fields', jsonb_array_length(coalesce(manifest -> 'fields', '[]')),
      'items', jsonb_array_length(coalesce(manifest -> 'items', '[]')),
      'tags', jsonb_array_length(coalesce(manifest -> 'tags', '[]')),
      'item_tags', jsonb_array_length(coalesce(manifest -> 'item_tags', '[]')),
      'item_parts', jsonb_array_length(coalesce(manifest -> 'item_parts', '[]')),
      'values', jsonb_array_length(coalesce(manifest -> 'values', '[]')),
      'wear', jsonb_array_length(coalesce(manifest -> 'wear', '[]')),
      'accuracy', jsonb_array_length(coalesce(manifest -> 'accuracy', '[]')),
      'service', jsonb_array_length(coalesce(manifest -> 'service', '[]')),
      'valuations', jsonb_array_length(coalesce(manifest -> 'valuations', '[]')),
      'photos', jsonb_array_length(coalesce(manifest -> 'photos', '[]')),
      'journal', jsonb_array_length(coalesce(manifest -> 'journal', '[]')),
      'journal_sources', jsonb_array_length(coalesce(manifest -> 'journal_sources', '[]')),
      'attachments', jsonb_array_length(coalesce(manifest -> 'attachments', '[]')),
      'blog_posts', jsonb_array_length(coalesce(manifest -> 'blog_posts', '[]')),
      'invites', jsonb_array_length(coalesce(manifest -> 'collection_invites', '[]')),
      'grants_restored', restored, 'grants_as_invites', invited, 'grants_skipped', skipped,
      'removed_categories', to_jsonb(removed), 'applied', apply);
    if not apply then
      raise exception 'dry run' using errcode = 'ZSDRY';
    end if;
  exception when sqlstate 'ZSDRY' then
    null;
  end;
  return result;
end;
$function$;

-- 8. Reminders go to each item's owner.
drop function public.due_reminders(date, integer);
create function public.due_reminders(p_today date default current_date, p_days integer default 30)
returns table (item_id uuid, category_id uuid, title text, category_name text, kind text, due_on date, owner_email text)
language sql stable security definer set search_path = '' as $$
  select i.id, i.category_id, i.title, c.name, d.kind, d.due_on, u.email::text
  from public.items i
  join public.categories c on c.id = i.category_id
  join auth.users u on u.id = c.owner_id
  cross join lateral (values ('service', i.next_service_due), ('warranty', i.warranty_ends)) d (kind, due_on)
  where i.status in ('owned', 'in_service', 'loaned')
    and d.due_on between p_today - p_days and p_today + p_days
    and not exists (select 1 from public.reminder_log r where r.item_id = i.id and r.kind = d.kind and r.due_on = d.due_on)
  order by u.email, d.due_on, i.title, d.kind;
$$;
revoke all on function public.due_reminders(date, integer) from public, anon, authenticated;
grant execute on function public.due_reminders(date, integer) to service_role;

-- 9. Site Owners see every account (not collections) and can disable, remove,
-- promote or demote them.
create function watch_inventory_private.require_site_owner()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not watch_inventory_private.is_site_owner() then
    raise exception 'Only a site Owner can manage accounts.' using errcode = '42501';
  end if;
end;
$$;

create function public.list_accounts()
returns table (user_id uuid, email text, role text, created_at timestamptz, last_sign_in_at timestamptz, disabled boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform watch_inventory_private.require_site_owner();
  return query
    select u.id, u.email::text, coalesce(m.role, 'member'), u.created_at, u.last_sign_in_at,
      coalesce(u.banned_until > now(), false)
    from auth.users u left join public.members m on m.user_id = u.id
    order by lower(u.email);
end;
$$;

-- Disabling bans sign-in and ends refresh tokens; an open access token lasts
-- until it expires.
create function public.set_account_disabled(p_user uuid, p_disabled boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform watch_inventory_private.require_site_owner();
  if p_user = (select auth.uid()) then
    raise exception 'You cannot disable your own account.' using errcode = '22023';
  end if;
  update auth.users set banned_until = case when p_disabled then now() + interval '100 years' end where id = p_user;
  if not found then
    raise exception 'No such account.' using errcode = 'P0002';
  end if;
  if p_disabled then
    delete from auth.sessions where user_id = p_user;
  end if;
end;
$$;

create function public.set_site_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform watch_inventory_private.require_site_owner();
  if p_role not in ('owner', 'member') then
    raise exception 'Choose owner or member.' using errcode = '22023';
  end if;
  if p_role = 'member' and (select role from public.members where user_id = p_user) = 'owner'
    and (select count(*) from public.members where role = 'owner') = 1 then
    raise exception 'The site needs at least one Owner.' using errcode = '22023';
  end if;
  update public.members set role = p_role where user_id = p_user;
  if not found then
    raise exception 'No such account.' using errcode = 'P0002';
  end if;
end;
$$;

-- Returns the stored files of the removed account, for the app to delete.
create function public.remove_account(p_user uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_files jsonb;
begin
  perform watch_inventory_private.require_site_owner();
  if p_user = (select auth.uid()) then
    raise exception 'You cannot remove your own account.' using errcode = '22023';
  end if;
  if (select role from public.members where user_id = p_user) = 'owner'
    and (select count(*) from public.members where role = 'owner') = 1 then
    raise exception 'The site needs at least one Owner.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('bucket', f.bucket, 'path', f.path) order by f.bucket, f.path), '[]') into v_files
  from (
    select 'watch-photos' as bucket, p.path from public.item_photos p
      join public.items i on i.id = p.item_id join public.categories c on c.id = i.category_id where c.owner_id = p_user
    union all select 'watch-photos', p.thumb_path from public.item_photos p
      join public.items i on i.id = p.item_id join public.categories c on c.id = i.category_id
      where c.owner_id = p_user and p.thumb_path is not null
    union all select 'attachments', a.path from public.attachments a
      left join public.items i on i.id = a.item_id join public.categories c on c.id = coalesce(a.category_id, i.category_id)
      where c.owner_id = p_user and a.path is not null
    union all select 'category-icons', c.icon_path from public.categories c where c.owner_id = p_user and c.icon_path is not null
    union all select 'photo-inbox', b.path from public.inbox_photos b where b.user_id = p_user
    union all select 'photo-inbox', b.thumb_path from public.inbox_photos b where b.user_id = p_user and b.thumb_path is not null
  ) f;
  delete from auth.users where id = p_user;
  if not found then
    raise exception 'No such account.' using errcode = 'P0002';
  end if;
  return v_files;
end;
$$;

revoke all on function watch_inventory_private.require_site_owner(), public.list_accounts(),
  public.set_account_disabled(uuid, boolean), public.set_site_role(uuid, text), public.remove_account(uuid)
  from public, anon, authenticated;
grant execute on function watch_inventory_private.require_site_owner(), public.list_accounts(),
  public.set_account_disabled(uuid, boolean), public.set_site_role(uuid, text), public.remove_account(uuid)
  to authenticated;

-- Everything now uses session_ok, is_site_owner or category ownership.
drop function watch_inventory_private.is_owner();
