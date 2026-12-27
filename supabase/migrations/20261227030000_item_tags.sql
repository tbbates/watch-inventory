-- Free-form tags on items. A tag name is visible only to the owner, its creator,
-- or someone who can see an item carrying it, so names don't leak across categories.
create table public.tags (
  id uuid primary key default gen_random_uuid(),
  name text not null check (name = btrim(name) and length(name) between 1 and 40),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index tags_name_key on public.tags (lower(name));

create table public.item_tags (
  item_id uuid not null references public.items (id) on delete cascade,
  tag_id uuid not null references public.tags (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (item_id, tag_id)
);
create index item_tags_tag on public.item_tags (tag_id);

revoke all on public.tags, public.item_tags from public, anon, authenticated;
-- New tags come only through add_item_tags; the owner renames and deletes.
grant select, update (name), delete on public.tags to authenticated;
grant select, insert (item_id, tag_id), delete on public.item_tags to authenticated;

alter table public.tags enable row level security;
alter table public.item_tags enable row level security;

create policy item_tags_view on public.item_tags for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy item_tags_create on public.item_tags for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
create policy item_tags_delete on public.item_tags for delete to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));

-- The item_tags subquery runs under item_tags RLS, so it sees only visible items.
create policy tags_view on public.tags for select to authenticated
  using ((select watch_inventory_private.is_owner()) or created_by = (select auth.uid())
    or exists (select 1 from public.item_tags it where it.tag_id = tags.id));
create policy tags_owner_update on public.tags for update to authenticated
  using ((select watch_inventory_private.is_owner())) with check ((select watch_inventory_private.is_owner()));
create policy tags_owner_delete on public.tags for delete to authenticated
  using ((select watch_inventory_private.is_owner()));

-- Add up to 10 tags to an item by name, creating missing tags. Case-insensitive and
-- idempotent. Runs as definer so an editor can reuse a tag they can't see yet; the
-- caller must be able to edit the item.
create function public.add_item_tags(p_item_id uuid, p_names text[])
returns table (tag_id uuid, name text, created boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  n text;
  v_tag uuid;
  v_new boolean;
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
    insert into public.tags (name, created_by) values (n, auth.uid())
      on conflict (lower(name)) do nothing returning id into v_tag;
    v_new := v_tag is not null;
    if not v_new then
      select t.id into v_tag from public.tags t where lower(t.name) = lower(n);
    end if;
    insert into public.item_tags (item_id, tag_id) values (p_item_id, v_tag) on conflict do nothing;
    return query select t.id, t.name, v_new from public.tags t where t.id = v_tag;
  end loop;
end;
$$;
revoke all on function public.add_item_tags(uuid, text[]) from public, anon;
grant execute on function public.add_item_tags(uuid, text[]) to authenticated;

-- Owner only (through RLS): move every item from one tag to another, then drop the first.
create function public.merge_tags(p_from uuid, p_into uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_from = p_into then return; end if;
  if not exists (select 1 from public.tags where id = p_into) then
    raise exception 'Tag not found.' using errcode = 'P0002';
  end if;
  insert into public.item_tags (item_id, tag_id)
    select item_id, p_into from public.item_tags where tag_id = p_from on conflict do nothing;
  delete from public.tags where id = p_from;
  if not found then
    raise exception 'Only the owner can merge tags.' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.merge_tags(uuid, uuid) from public, anon;
grant execute on function public.merge_tags(uuid, uuid) to authenticated;

-- Backups (manifest version 2) now carry tags; older v2 files without them still restore.
create or replace function public.restore_collection(manifest jsonb, apply boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  removed text[];
  restored int := 0;
  invited int := 0;
  skipped int := 0;
  g record;
begin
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
$$;

