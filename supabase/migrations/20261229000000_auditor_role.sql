-- The old viewer role becomes auditor (sees everything in a category). A new
-- viewer role sees everything except money: money fields and valuations.
alter table public.member_categories drop constraint member_categories_role_check;
alter table public.invite_categories drop constraint invite_categories_role_check;
update public.member_categories set role = 'auditor' where role = 'viewer';
update public.invite_categories set role = 'auditor' where role = 'viewer';
alter table public.member_categories add constraint member_categories_role_check
  check (role in ('editor', 'auditor', 'viewer'));
alter table public.invite_categories add constraint invite_categories_role_check
  check (role in ('editor', 'auditor', 'viewer'));

create or replace function watch_inventory_private.can_view(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) in ('owner', 'editor', 'auditor', 'viewer');
$$;

create function watch_inventory_private.can_see_money(cat uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select watch_inventory_private.category_role(cat) in ('owner', 'editor', 'auditor');
$$;
revoke all on function watch_inventory_private.can_see_money(uuid) from public, anon, authenticated;
grant execute on function watch_inventory_private.can_see_money(uuid) to authenticated;

drop policy values_view on public.item_values;
create policy values_view on public.item_values for select to authenticated
  using ((select watch_inventory_private.can_see_money(watch_inventory_private.item_category(item_id)))
    or ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id)))
      and not exists (select 1 from public.category_fields f where f.id = field_id and f.field_type = 'money')));

drop policy item_valuations_view on public.item_valuations;
create policy item_valuations_view on public.item_valuations for select to authenticated
  using ((select watch_inventory_private.can_see_money(watch_inventory_private.item_category(item_id))));
