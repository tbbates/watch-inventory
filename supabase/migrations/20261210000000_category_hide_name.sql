-- Let an owner show only a category's icon on the collection grid, hiding its name.
alter table public.categories add column hide_name boolean not null default false;
