-- Each member's chat assistant for AI buttons. Only its owner can see it.
create table public.assistant_preferences (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  assistant text not null check (assistant in ('claude', 'chatgpt', 'grok', 'gemini', 'other')),
  updated_at timestamptz not null default now()
);

revoke all on public.assistant_preferences from public, anon, authenticated;
grant select, insert (assistant, updated_at), update (assistant, updated_at), delete
  on public.assistant_preferences to authenticated;

alter table public.assistant_preferences enable row level security;

create policy assistant_preferences_own on public.assistant_preferences for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
