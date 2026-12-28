-- Per-category label for the wear button (eg: "Fished with it today").
-- Null means the default "Wore it today". Restore leaves it null for older
-- backups, since jsonb_populate_recordset fills missing keys with null.
alter table public.categories add column today_action text
  check (char_length(today_action) between 1 and 60);
grant update (today_action) on public.categories to authenticated;
