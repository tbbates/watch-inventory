-- One AI provider key per member, encrypted by the app. Only its owner can see it.
create table public.ai_credentials (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai', 'xai')),
  key_ciphertext text not null check (key_ciphertext like 'v1:%' and length(key_ciphertext) <= 2000),
  key_hint text not null check (length(key_hint) between 1 and 4),
  updated_at timestamptz not null default now()
);

revoke all on public.ai_credentials from public, anon, authenticated;
grant select, insert (provider, key_ciphertext, key_hint, updated_at), update (provider, key_ciphertext, key_hint, updated_at), delete
  on public.ai_credentials to authenticated;

alter table public.ai_credentials enable row level security;

create policy ai_credentials_own on public.ai_credentials for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
