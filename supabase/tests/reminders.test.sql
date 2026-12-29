-- due_reminders: service and warranty dates inside the window, each date once. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Reminders test failed: %', description;
  end if;
end;
$$;

insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000001', 'owner@example.test');
insert into public.categories (owner_id, id, name, position) values ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 10);
insert into public.items (id, category_id, title, next_service_due, warranty_ends) values
  ('10000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Due soon', '2027-01-20', null),
  ('10000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'Overdue', '2026-12-10', '2027-01-26'),
  ('10000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'Later', '2027-01-28', '2027-06-01'),
  ('10000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-000000000001', 'Long gone', '2026-11-26', '2026-01-01');
insert into public.items (category_id, title, next_service_due, status) values
  ('a0000000-0000-0000-0000-000000000001', 'Sold', '2027-01-05', 'sold'),
  ('a0000000-0000-0000-0000-000000000001', 'Wished', '2027-01-05', 'wishlist'),
  ('a0000000-0000-0000-0000-000000000001', 'Away', '2027-01-06', 'in_service');

set local role service_role;
create temp table due as select * from public.due_reminders('2026-12-27', 30);
select pg_temp.check((select array_agg(title || ':' || kind || ':' || due_on order by due_on, title) from due)
  = array['Overdue:service:2026-12-10', 'Away:service:2027-01-06', 'Due soon:service:2027-01-20', 'Overdue:warranty:2027-01-26'],
  'held items only, dates from 30 days back to 30 days ahead, sorted by date');
select pg_temp.check((select bool_and(category_name = 'Alpha' and category_id = 'a0000000-0000-0000-0000-000000000001') from due),
  'rows carry the category');

insert into public.reminder_log (item_id, kind, due_on)
  values ('10000000-0000-0000-0000-000000000001', 'service', '2027-01-20') on conflict do nothing;
insert into public.reminder_log (item_id, kind, due_on)
  values ('10000000-0000-0000-0000-000000000001', 'service', '2027-01-20') on conflict do nothing;
select pg_temp.check((select count(*) = 3 from public.due_reminders('2026-12-27', 30)), 'a sent reminder is not repeated');

update public.items set next_service_due = '2027-01-25' where id = '10000000-0000-0000-0000-000000000001';
select pg_temp.check(exists (select from public.due_reminders('2026-12-27', 30) where title = 'Due soon'),
  'a new due date gets a new reminder');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe reminders';
rollback;
