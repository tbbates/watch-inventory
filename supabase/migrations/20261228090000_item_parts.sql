-- An item can be a setup made of other items (eg: a rod and reel).
-- A part may sit in several setups and come from any category.
create table public.item_parts (
  setup_id uuid not null references public.items (id) on delete cascade,
  part_id uuid not null references public.items (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (setup_id, part_id),
  check (setup_id <> part_id)
);
create index item_parts_part on public.item_parts (part_id);

revoke all on public.item_parts from public, anon, authenticated;
grant select, insert (setup_id, part_id), delete on public.item_parts to authenticated;
alter table public.item_parts enable row level security;

-- A link shows only when both items are visible; the setup's editors manage it.
create policy item_parts_view on public.item_parts for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(setup_id)))
    and (select watch_inventory_private.can_view(watch_inventory_private.item_category(part_id))));
create policy item_parts_create on public.item_parts for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(setup_id)))
    and (select watch_inventory_private.can_view(watch_inventory_private.item_category(part_id))));
create policy item_parts_delete on public.item_parts for delete to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(setup_id))));

-- Connected apps may add parts but not remove them.
create policy oauth_no_delete on public.item_parts as restrictive for delete to authenticated
  using ((select auth.jwt() ->> 'client_id') is null);

-- Merge carries parts and setups over to the kept item. Body otherwise unchanged.
create or replace function public.merge_items(p_keep uuid, p_drop uuid, p_picks jsonb default '{}')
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
    status = case when p_picks ->> 'status' = 'drop' then d.status else k.status end,
    acquired_from = coalesce(k.acquired_from, d.acquired_from),
    departed_to = coalesce(k.departed_to, d.departed_to),
    departed_on = coalesce(k.departed_on, d.departed_on),
    included = case when k.included = '{}' then d.included else k.included end,
    next_service_due = coalesce(k.next_service_due, d.next_service_due),
    warranty_ends = coalesce(k.warranty_ends, d.warranty_ends)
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
  -- Links between the two items themselves are dropped, not turned into a self-link.
  insert into public.item_parts (setup_id, part_id, created_at)
    select case when setup_id = p_drop then p_keep else setup_id end,
      case when part_id = p_drop then p_keep else part_id end, created_at
    from public.item_parts
    where (setup_id = p_drop or part_id = p_drop)
      and not (setup_id in (p_keep, p_drop) and part_id in (p_keep, p_drop))
    on conflict do nothing;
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


-- Restore carries item parts. Body otherwise unchanged.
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
    insert into public.categories select * from jsonb_populate_recordset(null::public.categories,
      (select coalesce(jsonb_agg('{"tracks_accuracy": false}'::jsonb || r), '[]')
       from jsonb_array_elements(coalesce(manifest -> 'categories', '[]')) r));
    insert into public.category_fields select * from jsonb_populate_recordset(null::public.category_fields, manifest -> 'fields');
    -- Older backups have no status or checklist; fill the column defaults under each row.
    insert into public.items select * from jsonb_populate_recordset(null::public.items,
      (select coalesce(jsonb_agg('{"status": "owned", "included": []}'::jsonb || r), '[]')
       from jsonb_array_elements(coalesce(manifest -> 'items', '[]')) r));
    insert into public.tags select * from jsonb_populate_recordset(null::public.tags, manifest -> 'tags');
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
