-- search_collection: results follow RLS, snippets are escaped. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Search test failed: %', description;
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
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', 'member');
insert into public.categories (owner_id, id, name, position) values
  ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 10),
  ('00000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000003', 'Gamma', 12);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'auditor');
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-0000000000fa', 'a0000000-0000-0000-0000-000000000001', 'Reference', 'text', 0),
  ('f0000000-0000-0000-0000-0000000000fc', 'c0000000-0000-0000-0000-000000000003', 'Reference', 'text', 0);
insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Speedmaster Professional'),
  ('10000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000001', 'Tank <script>alert(1)</script>'),
  ('10000000-0000-0000-0000-0000000000c3', 'c0000000-0000-0000-0000-000000000003', 'Speedmaster Secret');
insert into public.item_values (item_id, field_id, value_text) values
  ('10000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000fa', '311.30.42.30.01.005'),
  ('10000000-0000-0000-0000-0000000000c3', 'f0000000-0000-0000-0000-0000000000fc', '311.30.99.99.99.999');
insert into public.journal_entries (id, item_id, author_id, author_email, body) values
  ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001',
    'owner@example.test', 'Serviced the movement & regulated <b>it</b> today'),
  ('30000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-000000000001',
    'owner@example.test', 'Serviced the gamma watch');
insert into public.tags (owner_id, id, name, created_by) values
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-0000000000a1', 'moonwatch', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-0000000000c3', 'moonsecret', '00000000-0000-0000-0000-000000000001');
insert into public.item_tags (item_id, tag_id) values
  ('10000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000a1'),
  ('10000000-0000-0000-0000-0000000000c3', '60000000-0000-0000-0000-0000000000c3');
insert into public.item_valuations (item_id, amount, currency, as_of, source, note, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', 9000, 'USD', '2026-05-01', 'appraisal', 'Appraised at Bucherer', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-0000000000c3', 9000, 'USD', '2026-05-01', 'appraisal', 'Secret appraiser', '00000000-0000-0000-0000-000000000001');
insert into public.service_records (item_id, serviced_on, serviced_by, work_done, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', '2026-05-01', 'Rolex Dallas', 'Replaced mainspring', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-0000000000c3', '2026-05-01', 'Secret shop', 'Hairspring', '00000000-0000-0000-0000-000000000001');
update public.items set acquired_from = 'Grandfather Joe', departed_to = 'Cousin Ann' where id = '10000000-0000-0000-0000-0000000000a1';
update public.items set acquired_from = 'Secret estate' where id = '10000000-0000-0000-0000-0000000000c3';
update public.categories set tracks_accuracy = true;
insert into public.accuracy_checks (item_id, checked_on, seconds_per_day, note, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', '2026-12-01', 4, 'Checked on the Weishi timegrapher', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-0000000000c3', '2026-12-01', 4, 'Secret timegrapher', '00000000-0000-0000-0000-000000000001');

set local role authenticated;

-- Member: viewer on Alpha only.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
create temp table hits as select * from public.search_collection('speedmaster');
select pg_temp.check((select count(*) = 1 and bool_and(item_id = '10000000-0000-0000-0000-0000000000a1' and kind = 'item')
  from hits), 'member finds the Alpha title, not the Gamma one');
select pg_temp.check((select category_name = 'Alpha' and snippet like '%<mark>Speedmaster</mark>%' from hits),
  'title hit carries category and a highlighted snippet');
select pg_temp.check((select count(*) = 1 and bool_and(kind = 'item' and snippet like '%<mark>311.30</mark>%')
  from public.search_collection('311.30')), 'partial reference matches by substring, Gamma hidden');
select pg_temp.check((select count(*) = 1 and bool_and(kind = 'journal' and entry_id = '30000000-0000-0000-0000-0000000000a1')
  from public.search_collection('servicing')), 'journal hit by stem, Gamma entry hidden');
select pg_temp.check((select count(*) = 1 and bool_and(kind = 'tag' and tag_id = '60000000-0000-0000-0000-0000000000a1')
  from public.search_collection('moon')), 'tag hit for visible items only');
select pg_temp.check(not exists (select from public.search_collection('secret')), 'nothing from Gamma at all');
select pg_temp.check((select count(*) = 1 and bool_and(kind = 'item' and item_id = '10000000-0000-0000-0000-0000000000a1'
  and snippet like 'Value note: %<mark>Bucherer</mark>%') from public.search_collection('bucherer')), 'valuation notes are searched');
select pg_temp.check((select count(*) = 1 and bool_and(kind = 'item' and item_id = '10000000-0000-0000-0000-0000000000a1'
  and snippet like 'Service: Rolex Dallas: %<mark>mainspring</mark>%') from public.search_collection('mainspring')),
  'service records are searched');
select pg_temp.check((select count(*) = 1 from public.search_collection('dallas')), 'service shop is searched');
select pg_temp.check((select count(*) = 1 and bool_and(snippet like 'Came from: %<mark>Grandfather</mark>%')
  from public.search_collection('grandfather')), 'provenance is searched');
select pg_temp.check((select count(*) = 1 and bool_and(snippet like 'Went to: %<mark>Ann</mark>%')
  from public.search_collection('ann')), 'who it went to is searched');
select pg_temp.check((select count(*) = 1 and bool_and(snippet like 'Accuracy note: %<mark>Weishi</mark>%')
  from public.search_collection('weishi')), 'accuracy notes are searched');

-- Snippets escape stored HTML; only <mark> survives.
select pg_temp.check((select snippet = 'Tank &lt;script&gt;alert(1)&lt;/script&gt;'
  or snippet like '%&lt;<mark>script</mark>&gt;%' from public.search_collection('script') where kind = 'item'),
  'title snippet escapes tags');
-- ts_headline drops markup from word hits; the substring path escapes it.
select pg_temp.check((select snippet like '%&amp; <mark>regulated</mark>%' and snippet not like '%<b>%'
  from public.search_collection('regulated') where kind = 'journal'), 'journal snippet escapes & and drops tags');
select pg_temp.check(not exists (select from public.search_collection('<mark>')), 'markup in the query matches nothing odd');

-- Filters and limits.
select pg_temp.check((select bool_and(kind = 'tag') from public.search_collection('moon', array['tag'])),
  'kinds filter restricts kinds');
select pg_temp.check(not exists (select from public.search_collection('speedmaster', null, 'c0000000-0000-0000-0000-000000000003')),
  'category filter cannot reach a hidden category');
select pg_temp.check(not exists (select from public.search_collection(' a ')), 'one-character query returns nothing');

-- Owner sees both categories.
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-0000-0000-000000000001',
  'email', 'owner@example.test', 'role', 'authenticated', 'aal', 'aal2')::text, true);
select pg_temp.check((select count(*) = 2 from public.search_collection('speedmaster', array['item'])), 'owner finds both titles');
select pg_temp.check((select count(*) = 1 from public.search_collection('speedmaster', array['item'], max => 1)), 'max caps results');

-- Anonymous gets nothing.
set local role anon;
do $$ begin
  perform public.search_collection('speedmaster');
  raise exception 'Search test failed: anon can call search_collection';
exception when insufficient_privilege then null;
end $$;

select '1..1' as tap
union all select 'ok 1 - Zeit Safe search';
rollback;
