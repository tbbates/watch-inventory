-- Auditor sees everything in a category. Viewer sees everything but money.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Role test failed: %', description;
  end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'auditor@example.test', now()),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'auditor@example.test', 'member'),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', 'member');

insert into public.categories (owner_id, id, name, position) values ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 0);
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'model', 'text', 0),
  ('f0000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000001', 'purchase_price', 'money', 1);
insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Alpha item');
insert into public.item_values (item_id, field_id, value_text, value_number, value_currency) values
  ('10000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000a1', 'Sub', null, null),
  ('10000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000a2', null, 9000, 'USD');
insert into public.item_valuations (item_id, amount, currency, as_of, source, note, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', 12000, 'USD', '2026-06-01', 'appraisal', 'Bucherer', '00000000-0000-0000-0000-000000000001');

insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'auditor'),
  ('00000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'viewer');
insert into public.collection_invites (invited_by, email) values ('00000000-0000-0000-0000-000000000001', 'invited@example.test');
insert into public.invite_categories (invited_by, email, category_id, role) values
  ('00000000-0000-0000-0000-000000000001', 'invited@example.test', 'a0000000-0000-0000-0000-000000000001', 'auditor');

set local role authenticated;

select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'auditor@example.test');
select pg_temp.check((select count(*) from public.item_values) = 2, 'auditor sees every field');
select pg_temp.check((select count(*) from public.item_valuations) = 1, 'auditor sees valuations');
select pg_temp.check((select count(*) from public.item_current_valuations) = 1, 'auditor sees current value');
update public.items set title = 'Changed' where true;
select pg_temp.check((select title from public.items) = 'Alpha item', 'auditor cannot edit');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.check((select count(*) from public.items) = 1, 'viewer sees the item');
select pg_temp.check((select array_agg(field_id::text) from public.item_values) = array['f0000000-0000-0000-0000-0000000000a1'],
  'viewer sees text fields, not money fields');
select pg_temp.check(not exists (select from public.item_valuations), 'viewer sees no valuations');
select pg_temp.check(not exists (select from public.item_current_valuations), 'viewer sees no current value');
select pg_temp.check(not exists (select from public.search_collection('bucherer')), 'viewer cannot search valuation notes');
update public.items set title = 'Changed' where true;
select pg_temp.check((select title from public.items) = 'Alpha item', 'viewer cannot edit');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe auditor and viewer roles';
rollback;
