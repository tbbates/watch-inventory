-- Small copies of item photos for grids and galleries. Made in the browser at
-- upload; the original stays untouched. Null until a thumbnail exists.
alter table public.item_photos add column thumb_path text unique;
grant update (thumb_path) on public.item_photos to authenticated;

-- Editors who can remove a photo can remove its thumbnail file too.
drop policy item_objects_delete on storage.objects;
create policy item_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'watch-photos' and exists (select 1 from public.item_photos p
    where (p.path = objects.name or p.thumb_path = objects.name)
      and (select watch_inventory_private.can_edit(watch_inventory_private.item_category(p.item_id)))));
