-- can_edit() is null, not false, for a category with no grant, so "if not can_edit"
-- let any member set a cover on any item photo. Same function, strict check.
create or replace function public.set_item_cover(photo_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare target_item uuid; cat uuid;
begin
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
$$;
