-- Site Owners list, disable and remove accounts; reminders go to each owner.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Accounts test failed: %', description;
  end if;
end;
$$;

create function pg_temp.fails(statement text, state text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected % : %', state, description;
exception when others then
  if sqlstate <> state then raise exception 'Got % (%) instead of % : %', sqlstate, sqlerrm, state, description; end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', 'owner'),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@example.test', 'member');
insert into public.categories (id, owner_id, name, position) values
  ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'Watches', 0),
  ('b0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'Watches', 0);
insert into public.items (id, category_id, title, next_service_due) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Ann watch', '2027-01-10'),
  ('10000000-0000-0000-0000-0000000000b1', 'b0000000-0000-0000-0000-000000000001', 'Bob watch', '2027-01-12');
insert into public.item_photos (item_id, path, filename) values
  ('10000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-0000000000b1/p.jpg', 'p.jpg');

-- Reminders name each item's owner.
select pg_temp.check((select array_agg(owner_email || ':' || title order by title) from public.due_reminders('2027-01-01', 30))
  = array['ann@example.test:Ann watch', 'bob@example.test:Bob watch'], 'each due date names its owner');

set local role authenticated;

-- Bob is not a site Owner.
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000b1', 'bob@example.test');
select pg_temp.fails('select * from public.list_accounts()', '42501', 'members cannot list accounts');
select pg_temp.fails($q$select public.set_account_disabled('00000000-0000-0000-0000-0000000000a1', true)$q$, '42501',
  'members cannot disable accounts');
select pg_temp.fails($q$select public.set_site_role('00000000-0000-0000-0000-0000000000b1', 'owner')$q$, '42501',
  'members cannot make themselves Owner');

-- Ann is.
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000a1', 'ann@example.test');
select pg_temp.check((select array_agg(email || ':' || role order by email) from public.list_accounts())
  = array['ann@example.test:owner', 'bob@example.test:member'], 'an Owner lists every account');
select pg_temp.check(not exists (select from public.items where title = 'Bob watch'), 'an Owner still cannot see Bob''s items');
select pg_temp.fails($q$select public.set_account_disabled('00000000-0000-0000-0000-0000000000a1', true)$q$, '22023',
  'an Owner cannot disable herself');
select public.set_account_disabled('00000000-0000-0000-0000-0000000000b1', true);
select pg_temp.check((select disabled from public.list_accounts() where email = 'bob@example.test'), 'Bob is disabled');
select public.set_account_disabled('00000000-0000-0000-0000-0000000000b1', false);
select pg_temp.check(not (select disabled from public.list_accounts() where email = 'bob@example.test'), 'Bob is enabled again');
select pg_temp.fails($q$select public.set_site_role('00000000-0000-0000-0000-0000000000a1', 'member')$q$, '22023',
  'the last Owner cannot step down');
select public.set_site_role('00000000-0000-0000-0000-0000000000b1', 'owner');
select pg_temp.check((select role from public.list_accounts() where email = 'bob@example.test') = 'owner', 'Bob is now an Owner');
select public.set_site_role('00000000-0000-0000-0000-0000000000b1', 'member');
select pg_temp.fails($q$select public.remove_account('00000000-0000-0000-0000-0000000000a1')$q$, '22023',
  'an Owner cannot remove herself');
select pg_temp.check(public.remove_account('00000000-0000-0000-0000-0000000000b1')
  = '[{"bucket": "watch-photos", "path": "10000000-0000-0000-0000-0000000000b1/p.jpg"}]'::jsonb,
  'removing returns the files to delete');

reset role;
select pg_temp.check(not exists (select from auth.users where email = 'bob@example.test')
  and not exists (select from public.categories where owner_id = '00000000-0000-0000-0000-0000000000b1'),
  'the account and its collection are gone');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe accounts';
rollback;
