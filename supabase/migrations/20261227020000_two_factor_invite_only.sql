-- Once the owner has a verified authenticator, owner rights need a two-factor
-- (aal2) session. Before enrolment nothing changes, so this is safe to deploy.
-- Never null: callers like restore_collection test "not is_owner()".
create or replace function watch_inventory_private.is_owner()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()) and role = 'owner')
    and ((select auth.jwt() ->> 'aal') is not distinct from 'aal2' or not exists (
      select 1 from auth.mfa_factors f where f.user_id = (select auth.uid()) and f.status = 'verified'));
$$;

-- Sign-up is by invitation only. The first account (no members yet) bootstraps the owner.
create function watch_inventory_private.require_invite()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.members)
    or exists (select 1 from public.collection_invites where email = lower(new.email)) then
    return new;
  end if;
  raise exception 'Sign-up is by invitation only.' using errcode = '42501';
end;
$$;
revoke all on function watch_inventory_private.require_invite() from public, anon, authenticated;

create trigger require_invite before insert on auth.users
  for each row execute function watch_inventory_private.require_invite();
