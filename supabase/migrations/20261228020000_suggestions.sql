-- Cached Claude suggestions per category, and names a member chose to hide.
create table public.category_suggestions (
  category_id uuid primary key references public.categories (id) on delete cascade,
  items_hash text not null check (length(items_hash) = 64),
  suggestions jsonb not null check (jsonb_typeof(suggestions) = 'array'),
  created_at timestamptz not null default now()
);

create table public.suggestion_dismissals (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories (id) on delete cascade,
  name text not null check (name = btrim(name) and length(name) between 1 and 200),
  dismissed_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index suggestion_dismissals_name_key on public.suggestion_dismissals (category_id, lower(name));

revoke all on public.category_suggestions, public.suggestion_dismissals from public, anon, authenticated;
grant select, insert, update (items_hash, suggestions, created_at) on public.category_suggestions to authenticated;
grant delete on public.category_suggestions to authenticated;
grant select, insert (category_id, name) on public.suggestion_dismissals to authenticated;

alter table public.category_suggestions enable row level security;
alter table public.suggestion_dismissals enable row level security;

create policy category_suggestions_view on public.category_suggestions for select to authenticated
  using ((select watch_inventory_private.can_view(category_id)));
create policy category_suggestions_create on public.category_suggestions for insert to authenticated
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy category_suggestions_update on public.category_suggestions for update to authenticated
  using ((select watch_inventory_private.can_edit(category_id)))
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy category_suggestions_delete on public.category_suggestions for delete to authenticated
  using ((select watch_inventory_private.can_edit(category_id)));

create policy suggestion_dismissals_view on public.suggestion_dismissals for select to authenticated
  using ((select watch_inventory_private.can_view(category_id)));
create policy suggestion_dismissals_create on public.suggestion_dismissals for insert to authenticated
  with check ((select watch_inventory_private.can_edit(category_id)) and dismissed_by = (select auth.uid()));

-- Claims a suggestions run for a category: true when no run started in the last
-- 10 minutes. Runs as the caller, so RLS limits it to editors and the owner.
create function public.claim_suggestion_run(p_category_id uuid)
returns boolean language sql security invoker set search_path = '' as $$
  with claimed as (
    insert into public.category_suggestions (category_id, items_hash, suggestions)
    values (p_category_id, repeat('0', 64), '[]')
    on conflict (category_id) do update set created_at = now()
      where public.category_suggestions.created_at < now() - interval '10 minutes'
    returning 1)
  select exists (select 1 from claimed);
$$;
revoke all on function public.claim_suggestion_run(uuid) from public, anon;
grant execute on function public.claim_suggestion_run(uuid) to authenticated;
