-- Item photo uploads verify the object (storage info) before writing the
-- item_photos row, so reads must be authorized by the item-id path prefix,
-- the same way item_objects_upload authorizes inserts. Requiring the row
-- made every upload fail its "complete" step with a 400 from storage.
drop policy item_objects_read on storage.objects;
create policy item_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'watch-photos'
    and (select watch_inventory_private.can_view(watch_inventory_private.item_category(
      nullif(split_part(name, '/', 1), '')::uuid))));
