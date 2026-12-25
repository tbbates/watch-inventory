-- Let editors mark one uploaded image per journal entry as its cover.
alter table public.attachments add column is_cover boolean not null default false;
alter table public.attachments add constraint attachments_cover_entry_file
  check (not is_cover or (entry_id is not null and path is not null));
create unique index attachments_one_cover_per_entry on public.attachments (entry_id) where is_cover;

grant update (is_cover) on public.attachments to authenticated;

create policy attachments_update on public.attachments for update to authenticated
  using ((select watch_inventory_private.can_edit(
    coalesce(category_id, watch_inventory_private.item_category(item_id)))))
  with check ((select watch_inventory_private.can_edit(
    coalesce(category_id, watch_inventory_private.item_category(item_id)))));
