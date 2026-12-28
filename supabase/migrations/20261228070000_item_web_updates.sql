-- One web update per item per 10 minutes caps AI spend.
create table public.item_web_updates (
  item_id uuid primary key references public.items (id) on delete cascade,
  ran_at timestamptz not null default now()
);
revoke all on public.item_web_updates from public, anon, authenticated;
grant select, insert (item_id), update (ran_at) on public.item_web_updates to authenticated;
alter table public.item_web_updates enable row level security;
create policy item_web_updates_view on public.item_web_updates for select to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
create policy item_web_updates_create on public.item_web_updates for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
create policy item_web_updates_update on public.item_web_updates for update to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));

-- True when no web update ran for the item in the last 10 minutes. Runs as the caller.
create function public.claim_item_web_update(p_item_id uuid)
returns boolean language sql security invoker set search_path = '' as $$
  with claimed as (
    insert into public.item_web_updates (item_id) values (p_item_id)
    on conflict (item_id) do update set ran_at = now()
      where public.item_web_updates.ran_at < now() - interval '10 minutes'
    returning 1)
  select exists (select 1 from claimed);
$$;
revoke all on function public.claim_item_web_update(uuid) from public, anon;
grant execute on function public.claim_item_web_update(uuid) to authenticated;
