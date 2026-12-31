-- table_columns: each member saves their own columns, for categories they can see. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Table columns test failed: %', description;
  end if;
end;
$$;

create function pg_temp.denied(statement text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected a refusal: %', description;
exception when insufficient_privilege then
  null;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text, client text default null)
returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', user_id, 'email', email,
    'role', 'authenticated', 'client_id', client))::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', 'owner'),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@example.test', 'member');
insert into public.categories (id, owner_id, name, position) values
  ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'Watches', 0),
  ('a0000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000a1', 'Rings', 1);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-0000000000b1', 'a0000000-0000-0000-0000-000000000001', 'viewer');

set local role authenticated;

select pg_temp.sign_in('00000000-0000-0000-0000-0000000000a1', 'ann@example.test');
insert into public.table_columns (category_id, field_order) values
  ('a0000000-0000-0000-0000-000000000001', array['f0000000-0000-0000-0000-000000000001'::uuid]),
  ('a0000000-0000-0000-0000-000000000002', '{}');
insert into public.table_columns (category_id, field_order, hidden) values
  ('a0000000-0000-0000-0000-000000000001', array['f0000000-0000-0000-0000-000000000002'::uuid], '{}')
  on conflict (user_id, category_id) do update
  set category_id = excluded.category_id, field_order = excluded.field_order, hidden = excluded.hidden;
select pg_temp.check((select count(*) from public.table_columns) = 2, 'one row per category');
select pg_temp.check((select field_order from public.table_columns where category_id = 'a0000000-0000-0000-0000-000000000001')
  = array['f0000000-0000-0000-0000-000000000002'::uuid], 'saving again replaces the order');

select pg_temp.sign_in('00000000-0000-0000-0000-0000000000b1', 'bob@example.test');
select pg_temp.check((select count(*) from public.table_columns) = 0, 'another member''s columns are not visible');
insert into public.table_columns (category_id) values ('a0000000-0000-0000-0000-000000000001');
select pg_temp.check((select count(*) from public.table_columns) = 1, 'a viewer saves their own columns');
select pg_temp.denied($q$insert into public.table_columns (category_id) values ('a0000000-0000-0000-0000-000000000002')$q$,
  'no columns for a category that is not shared');
select pg_temp.denied($q$insert into public.table_columns (user_id, category_id)
  values ('00000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001')$q$, 'no writing for someone else');

select pg_temp.sign_in('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', 'c0000000-0000-0000-0000-000000000001');
select pg_temp.check((select count(*) from public.table_columns) = 0, 'connected apps see no columns');

reset role;
set local role anon;
select pg_temp.denied('select 1 from public.table_columns', 'anon read');
reset role;

select '1..1' as tap
union all select 'ok 1 - Table columns';
rollback;
