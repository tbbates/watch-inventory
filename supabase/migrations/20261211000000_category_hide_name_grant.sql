-- The hide_name column needs its own column-level UPDATE grant for the Data API;
-- the original categories grant only covered name, icon_path, position.
grant update (hide_name) on public.categories to authenticated;
