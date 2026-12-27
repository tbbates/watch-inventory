-- Members could not read their own member_categories rows, so categories_view
-- (which checks member_categories as the caller) hid every category from them.
create policy member_categories_self on public.member_categories for select to authenticated
  using (user_id = (select auth.uid()));
