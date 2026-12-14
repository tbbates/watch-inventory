-- 20261208000000 enabled RLS on item_photos but created no policies, so
-- every read and write by authenticated users was denied. Mirror the
-- item_values policies: view by category viewers, write by editors.
create policy photos_view on public.item_photos for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy photos_write on public.item_photos for all to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
