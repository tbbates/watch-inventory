-- claim_item_web_update: one run per item per 10 minutes, editors only. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Web update test failed: %', description;
  end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'email', email,
    'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', now()),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'member'),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', 'member');
insert into public.categories (owner_id, id, name, position) values ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 10);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'viewer');
insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001', 'Keep');

set local role authenticated;

select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
do $$ begin
  perform public.claim_item_web_update('10000000-0000-0000-0000-00000000000a');
  raise exception 'Web update test failed: viewer claimed';
exception when insufficient_privilege then null;
end $$;

select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
select pg_temp.check(public.claim_item_web_update('10000000-0000-0000-0000-00000000000a'), 'first claim');
select pg_temp.check(not public.claim_item_web_update('10000000-0000-0000-0000-00000000000a'), 'second claim within 10 minutes');
update public.item_web_updates set ran_at = now() - interval '11 minutes' where item_id = '10000000-0000-0000-0000-00000000000a';
select pg_temp.check(public.claim_item_web_update('10000000-0000-0000-0000-00000000000a'), 'claim after 10 minutes');

select '1..1' as tap
union all select 'ok 1 - Web update claims';
rollback;
