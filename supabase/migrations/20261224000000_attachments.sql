-- Files and links attached to a category, an item, or one of an item's
-- journal entries. A row is either a stored file (path + filename) or a
-- URL. Access follows the owning category: viewers read, editors write.
create table public.attachments (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references public.categories (id) on delete cascade,
  item_id uuid references public.items (id) on delete cascade,
  entry_id uuid references public.journal_entries (id) on delete cascade,
  path text unique,
  filename text,
  url text,
  label text,
  created_at timestamptz not null default now(),
  check ((category_id is null) <> (item_id is null)),
  check (entry_id is null or item_id is not null),
  check ((path is not null and filename is not null and url is null)
    or (path is null and filename is null and url is not null))
);
create index attachments_category on public.attachments (category_id, created_at) where category_id is not null;
create index attachments_item on public.attachments (item_id, created_at) where item_id is not null;

revoke all on public.attachments from public, anon, authenticated;
grant select, insert, delete on public.attachments to authenticated;

alter table public.attachments enable row level security;

create policy attachments_view on public.attachments for select to authenticated
  using ((select watch_inventory_private.can_view(
    coalesce(category_id, watch_inventory_private.item_category(item_id)))));
create policy attachments_create on public.attachments for insert to authenticated
  with check (
    (select watch_inventory_private.can_edit(
      coalesce(category_id, watch_inventory_private.item_category(item_id))))
    and (entry_id is null or exists (
      select 1 from public.journal_entries j where j.id = entry_id and j.item_id = attachments.item_id)));
create policy attachments_delete on public.attachments for delete to authenticated
  using ((select watch_inventory_private.can_edit(
    coalesce(category_id, watch_inventory_private.item_category(item_id)))));

-- Object names are c/<category-id>/<uuid> or i/<item-id>/<uuid>, so storage
-- access is decided by the path prefix before any attachments row exists.
create function watch_inventory_private.attachment_object_category(object_name text)
returns uuid language sql stable security definer set search_path = '' as $$
  select case
    when split_part(object_name, '/', 2) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then null
    when split_part(object_name, '/', 1) = 'c' then split_part(object_name, '/', 2)::uuid
    when split_part(object_name, '/', 1) = 'i' then watch_inventory_private.item_category(split_part(object_name, '/', 2)::uuid)
  end;
$$;
revoke all on function watch_inventory_private.attachment_object_category(text) from public, anon, authenticated;
grant execute on function watch_inventory_private.attachment_object_category(text) to authenticated;

insert into storage.buckets (id, name, public, file_size_limit)
values ('attachments', 'attachments', false, 20971520);

create policy attachment_objects_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments'
    and (select watch_inventory_private.can_edit(watch_inventory_private.attachment_object_category(name))));
create policy attachment_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'attachments'
    and (select watch_inventory_private.can_view(watch_inventory_private.attachment_object_category(name))));
create policy attachment_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'attachments'
    and (select watch_inventory_private.can_edit(watch_inventory_private.attachment_object_category(name))));
