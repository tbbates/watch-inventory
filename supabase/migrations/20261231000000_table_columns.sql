-- Each member's table view columns per category: the order of its fields and
-- which are hidden. Fields missing from both lists (added later) show last.
create table public.table_columns (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  category_id uuid not null references public.categories (id) on delete cascade,
  field_order uuid[] not null default '{}' check (cardinality(field_order) <= 500),
  hidden uuid[] not null default '{}' check (cardinality(hidden) <= 500),
  primary key (user_id, category_id)
);
create index table_columns_category on public.table_columns (category_id);

revoke all on public.table_columns from public, anon, authenticated;
grant select, insert (category_id, field_order, hidden), update (category_id, field_order, hidden)
  on public.table_columns to authenticated;

alter table public.table_columns enable row level security;

create policy table_columns_own on public.table_columns for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and (select watch_inventory_private.can_view(category_id)));
-- Connected apps have no table view.
create policy table_columns_no_oauth on public.table_columns as restrictive for all to authenticated
  using ((select auth.jwt() ->> 'client_id') is null);
