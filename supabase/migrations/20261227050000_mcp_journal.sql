-- MCP connector: journal sources, create-or-append, and limits for OAuth tokens.
-- A token issued to an OAuth client carries a client_id claim. Such tokens can't
-- delete anything, and can write only the journal, journal sources, tags and links.

-- Owner rights through a connected app. Supabase OAuth tokens are always aal1, so
-- the owner's two-factor check can't pass from the token itself. Instead the consent
-- page, which needs a two-factor session, records the approved client here.
create table watch_inventory_private.oauth_approvals (
  user_id uuid not null references auth.users (id) on delete cascade,
  client_id uuid not null,
  approved_at timestamptz not null default now(),
  primary key (user_id, client_id)
);
alter table watch_inventory_private.oauth_approvals enable row level security;
revoke all on watch_inventory_private.oauth_approvals from public, anon, authenticated;

create function public.record_oauth_approval(p_client_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'Approve from the site, not from a connected app.' using errcode = '42501';
  end if;
  if (select auth.jwt() ->> 'aal') is distinct from 'aal2' and exists (
    select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified') then
    raise exception 'Two-factor sign-in is required.' using errcode = '42501';
  end if;
  if not exists (select 1 from auth.oauth_clients c where c.id = p_client_id and c.deleted_at is null) then
    raise exception 'Unknown client.' using errcode = '22023';
  end if;
  insert into watch_inventory_private.oauth_approvals (user_id, client_id)
  values ((select auth.uid()), p_client_id)
  on conflict (user_id, client_id) do update set approved_at = now();
end;
$$;
revoke all on function public.record_oauth_approval(uuid) from public, anon;
grant execute on function public.record_oauth_approval(uuid) to authenticated;

-- Browser session: aal2, or no authenticator yet. OAuth token: an approved client
-- whose consent is still active in Supabase.
create or replace function watch_inventory_private.is_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()) and role = 'owner')
    and case when (select auth.jwt() ->> 'client_id') is null then
      (select auth.jwt() ->> 'aal') is not distinct from 'aal2' or not exists (
        select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified')
    else exists (
      select 1 from watch_inventory_private.oauth_approvals a
      join auth.oauth_consents c on c.user_id = a.user_id and c.client_id = a.client_id and c.revoked_at is null
      where a.user_id = (select auth.uid()) and a.client_id::text = (select auth.jwt() ->> 'client_id'))
    end;
$$;

-- Lets the MCP route turn away an owner token that has no owner rights, so the app
-- re-authorizes through the consent page instead of silently seeing nothing.
create function public.has_owner_rights()
returns boolean language sql stable security invoker set search_path = '' as $$
  select watch_inventory_private.is_owner();
$$;
revoke all on function public.has_owner_rights() from public, anon;
grant execute on function public.has_owner_rights() to authenticated;

create table public.journal_sources (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.journal_entries (id) on delete cascade,
  item_id uuid not null references public.items (id) on delete cascade,
  kind text not null check (kind in ('plaud')),
  ref text not null check (length(ref) between 1 and 64),
  recorded_at timestamptz,
  title text check (length(title) <= 255),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (item_id, kind, ref)
);
create index journal_sources_entry on public.journal_sources (entry_id);
create index journal_sources_ref on public.journal_sources (kind, ref);
alter table public.journal_sources enable row level security;
revoke all on public.journal_sources from public, anon, authenticated;
grant select, insert (entry_id, item_id, kind, ref, recorded_at, title) on public.journal_sources to authenticated;
create policy sources_view on public.journal_sources for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy sources_create on public.journal_sources for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id)))
    and created_by = (select auth.uid())
    and exists (select 1 from public.journal_entries j where j.id = entry_id and j.item_id = journal_sources.item_id));

-- Create (p_entry_id null) or append, as the caller, so RLS applies. With a source,
-- a repeat call for the same item and recording returns the first entry unchanged.
-- A new entry is dated p_entry_date, else the recording's start, else now.
create function public.add_journal_text(p_item_id uuid, p_entry_id uuid, p_text text,
  p_kind text default null, p_ref text default null, p_recorded_at timestamptz default null,
  p_title text default null, p_entry_date timestamptz default null)
returns table (entry_id uuid, changed boolean)
language plpgsql security invoker set search_path = '' as $$
#variable_conflict use_column
declare v_entry uuid;
begin
  if coalesce(btrim(p_text), '') = '' then
    raise exception 'Write something first.' using errcode = '22023';
  end if;
  if p_kind is not null then
    select s.entry_id into v_entry from public.journal_sources s
      where s.item_id = p_item_id and s.kind = p_kind and s.ref = p_ref;
    if found then return query select v_entry, false; return; end if;
  end if;
  begin
    if p_entry_id is null then
      if length(p_text) > 12000 then
        raise exception 'Entries are limited to 12,000 characters.' using errcode = '22001';
      end if;
      insert into public.journal_entries (item_id, body, created_at)
        values (p_item_id, p_text, coalesce(p_entry_date, p_recorded_at, now())) returning id into v_entry;
    else
      update public.journal_entries j set body = j.body || E'\n\n' || p_text
        where j.id = p_entry_id and j.item_id = p_item_id
        returning j.id, length(j.body) into v_entry;
      if v_entry is null then
        raise exception 'That entry is not on this item.' using errcode = 'P0002';
      end if;
      if (select length(j.body) from public.journal_entries j where j.id = v_entry) > 12000 then
        raise exception 'Entries are limited to 12,000 characters.' using errcode = '22001';
      end if;
    end if;
    if p_kind is not null then
      insert into public.journal_sources (entry_id, item_id, kind, ref, recorded_at, title)
        values (v_entry, p_item_id, p_kind, p_ref, p_recorded_at, p_title);
    end if;
  exception when unique_violation then
    -- A concurrent call saved the same recording first; this attempt is rolled back.
    select s.entry_id into v_entry from public.journal_sources s
      where s.item_id = p_item_id and s.kind = p_kind and s.ref = p_ref;
    return query select v_entry, false;
    return;
  end;
  return query select v_entry, true;
end;
$$;
revoke all on function public.add_journal_text(uuid, uuid, text, text, text, timestamptz, text, timestamptz) from public, anon;
grant execute on function public.add_journal_text(uuid, uuid, text, text, text, timestamptz, text, timestamptz) to authenticated;

-- OAuth tokens: no deletes anywhere; inserts and updates only on the journal tables,
-- tags (insert only) and attachments (links).
do $$
declare t text;
begin
  foreach t in array array['items', 'item_values', 'item_photos', 'categories', 'category_fields',
    'members', 'member_categories', 'collection_invites', 'invite_categories', 'blog_posts',
    'attachments', 'journal_entries', 'journal_sources', 'tags', 'item_tags'] loop
    execute format('create policy oauth_no_delete on public.%I as restrictive for delete to authenticated
      using ((select auth.jwt() ->> ''client_id'') is null)', t);
    if t not in ('journal_entries', 'journal_sources', 'attachments', 'tags', 'item_tags') then
      execute format('create policy oauth_no_insert on public.%I as restrictive for insert to authenticated
        with check ((select auth.jwt() ->> ''client_id'') is null)', t);
    end if;
    if t not in ('journal_entries', 'journal_sources') then
      execute format('create policy oauth_no_update on public.%I as restrictive for update to authenticated
        using ((select auth.jwt() ->> ''client_id'') is null)', t);
    end if;
  end loop;
end $$;
create policy oauth_no_object_insert on storage.objects as restrictive for insert to authenticated
  with check ((select auth.jwt() ->> 'client_id') is null);
create policy oauth_no_object_update on storage.objects as restrictive for update to authenticated
  using ((select auth.jwt() ->> 'client_id') is null);
create policy oauth_no_object_delete on storage.objects as restrictive for delete to authenticated
  using ((select auth.jwt() ->> 'client_id') is null);

-- Definer functions bypass RLS, so they check for OAuth tokens themselves.
-- Bodies are unchanged apart from that check; restore_collection also restores
-- journal_sources.
CREATE OR REPLACE FUNCTION public.restore_collection(manifest jsonb, apply boolean DEFAULT false)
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
  if not watch_inventory_private.is_owner() then
    raise exception 'Only the owner can restore the collection.' using errcode = '42501';
  end if;
  if manifest ->> 'version' is distinct from '2' then
    raise exception 'This backup version is not supported.' using errcode = '22023';
  end if;
  -- Categories with no items (eg: the seeded ones) are replaced; anything else refuses.
  if exists (select 1 from public.items) or exists (select 1 from public.blog_posts)
    or exists (select 1 from public.attachments) or exists (select 1 from public.collection_invites)
    or exists (select 1 from public.member_categories) then
    raise exception 'The collection is not empty.' using errcode = '55000';
  end if;
  select coalesce(array_agg(name order by position, name), '{}') into removed from public.categories;

  begin
    delete from public.categories where true; -- pg_safeupdate refuses a bare delete over the API
    delete from public.tags where true; -- with no items, every tag is unused
    insert into public.categories select * from jsonb_populate_recordset(null::public.categories, manifest -> 'categories');
    insert into public.category_fields select * from jsonb_populate_recordset(null::public.category_fields, manifest -> 'fields');
    insert into public.items select * from jsonb_populate_recordset(null::public.items, manifest -> 'items');
    insert into public.tags select * from jsonb_populate_recordset(null::public.tags, manifest -> 'tags');
    insert into public.item_tags select * from jsonb_populate_recordset(null::public.item_tags, manifest -> 'item_tags');
    insert into public.item_values select * from jsonb_populate_recordset(null::public.item_values, manifest -> 'values');
    insert into public.item_photos select * from jsonb_populate_recordset(null::public.item_photos, manifest -> 'photos');
    insert into public.journal_entries select * from jsonb_populate_recordset(null::public.journal_entries, manifest -> 'journal');
    insert into public.journal_sources select * from jsonb_populate_recordset(null::public.journal_sources, manifest -> 'journal_sources');
    insert into public.attachments select * from jsonb_populate_recordset(null::public.attachments, manifest -> 'attachments');
    insert into public.blog_posts select * from jsonb_populate_recordset(null::public.blog_posts, manifest -> 'blog_posts');
    insert into public.collection_invites
      select * from jsonb_populate_recordset(null::public.collection_invites, manifest -> 'collection_invites');
    insert into public.invite_categories
      select * from jsonb_populate_recordset(null::public.invite_categories, manifest -> 'invite_categories');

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
      'values', jsonb_array_length(coalesce(manifest -> 'values', '[]')),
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

CREATE OR REPLACE FUNCTION public.set_item_cover(photo_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare target_item uuid; cat uuid;
begin
  if (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'Not available to connected apps.' using errcode = '42501';
  end if;
  select ip.item_id, i.category_id into target_item, cat
  from public.item_photos ip join public.items i on i.id = ip.item_id
  where ip.id = photo_id for no key update of i;
  if not found then raise no_data_found using message = 'Item photo not found'; end if;
  if watch_inventory_private.can_edit(cat) is not true then
    raise insufficient_privilege using message = 'Only owners and editors can set a cover';
  end if;
  perform 1 from public.item_photos where id = photo_id for update;
  update public.item_photos set is_cover = false where item_id = target_item and is_cover and id <> photo_id;
  update public.item_photos set is_cover = true where id = photo_id and not is_cover;
end;
$function$;

CREATE OR REPLACE FUNCTION public.claim_collection_invite()
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- Connected apps never claim invitations.
  if (auth.jwt() ->> 'client_id') is not null then return null; end if;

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
$function$;
