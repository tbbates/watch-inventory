-- Let an owner set the title/tooltip text shown for a category's icon.
alter table public.categories add column icon_title text;
grant update (icon_title) on public.categories to authenticated;
