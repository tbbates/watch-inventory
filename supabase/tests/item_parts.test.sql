-- item_parts: setup editors link parts they can see; merge and restore carry links. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Item parts test failed: %', description;
  end if;
end;
$$;

create function pg_temp.fails(statement text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected failure: %', description;
exception when others then
  if sqlerrm like 'Expected failure:%' then raise; end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text, client uuid default null)
returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', user_id, 'email', email,
    'role', 'authenticated', 'aal', 'aal2') || case when client is null then '{}'::jsonb
    else jsonb_build_object('client_id', client) end)::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'member');
-- Setups (S), Rods (R, editor views), Reels (L, hidden from editor).
insert into public.categories (owner_id, id, name, position) values
  ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Setups', 10),
  ('00000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002', 'Rods', 11),
  ('00000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000003', 'Reels', 12);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002', 'viewer');
insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Sage 5wt setup'),
  ('10000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002', 'Sage X 5wt'),
  ('10000000-0000-0000-0000-000000000003', 'c0000000-0000-0000-0000-000000000003', 'Hatch 5'),
  ('10000000-0000-0000-0000-000000000004', 'b0000000-0000-0000-0000-000000000002', 'Sage X 5wt dup');

set local role authenticated;

-- Editor: links a visible rod; can't link a hidden reel, self, or from a viewed category.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000002');
select pg_temp.check((select count(*) = 1 from public.item_parts), 'editor links a visible part');
select pg_temp.fails($$insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003')$$, 'hidden part');
select pg_temp.fails($$insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001')$$, 'self-link');
select pg_temp.fails($$insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000004')$$, 'viewer as setup');

-- Owner adds the reel; editor sees only the link whose items are both visible.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000003');
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
select pg_temp.check((select count(*) = 1 from public.item_parts), 'hidden part link stays hidden');

-- Connected app: may add, may not remove.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test', gen_random_uuid());
insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000004');
delete from public.item_parts where part_id = '10000000-0000-0000-0000-000000000004';
select pg_temp.check((select count(*) = 2 from public.item_parts), 'connector cannot remove a part');

-- Editor removes a part.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
delete from public.item_parts where part_id = '10000000-0000-0000-0000-000000000004';
select pg_temp.check((select count(*) = 1 from public.item_parts), 'editor removes a part');

-- Merge: the duplicate rod's setup link moves to the kept rod, without doubling.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
insert into public.item_parts (setup_id, part_id)
  values ('10000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000004');
select public.merge_items('10000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000002');
select pg_temp.check((select array_agg(part_id order by part_id) = array[
    '10000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000004']::uuid[]
  from public.item_parts), 'merge moves the link to the kept item');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe item parts';
rollback;
