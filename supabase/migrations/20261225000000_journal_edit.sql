-- Category editors may edit the text of any journal entry in that category.
grant update (body) on public.journal_entries to authenticated;

create policy journal_update on public.journal_entries for update to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
