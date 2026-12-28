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

-- Photos keep their original item-id path after a merge, so fall back to the photo row's item.
drop policy item_objects_read on storage.objects;
create policy item_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'watch-photos'
    and (select watch_inventory_private.can_view(coalesce(
      watch_inventory_private.item_category(nullif(split_part(name, '/', 1), '')::uuid),
      (select watch_inventory_private.item_category(p.item_id) from public.item_photos p
        where p.path = objects.name or p.thumb_path = objects.name limit 1)))));
