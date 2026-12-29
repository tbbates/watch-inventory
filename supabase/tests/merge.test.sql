-- merge_items: editors merge two items in one category; viewers and cross-category merges are refused. Rolled back.
begin;
set local storage.allow_delete_query = 'true';

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Merge test failed: %', description;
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
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', now()),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'member'),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', 'member');
insert into public.categories (owner_id, id, name, position) values
  ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 10),
  ('00000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002', 'Beta', 11);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'viewer');
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Dial color', 'text', 0),
  ('f0000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'Reference', 'text', 1),
  ('f0000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'Bracelet', 'text', 2);
-- K keeps, D is the duplicate, X is in another category, K2/D2 for the connector case.
insert into public.items (id, category_id, title, status) values
  ('10000000-0000-0000-0000-00000000000a', 'a0000000-0000-0000-0000-000000000001', 'Keep', 'owned'),
  ('10000000-0000-0000-0000-00000000000d', 'a0000000-0000-0000-0000-000000000001', 'Drop', 'sold'),
  ('10000000-0000-0000-0000-00000000000b', 'b0000000-0000-0000-0000-000000000002', 'Other category', 'owned'),
  ('10000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000001', 'Keep 2', 'owned'),
  ('10000000-0000-0000-0000-0000000000d2', 'a0000000-0000-0000-0000-000000000001', 'Drop 2', 'owned');
insert into public.item_values (item_id, field_id, value_text) values
  ('10000000-0000-0000-0000-00000000000a', 'f0000000-0000-0000-0000-000000000001', 'Black'),
  ('10000000-0000-0000-0000-00000000000a', 'f0000000-0000-0000-0000-000000000003', 'Oyster'),
  ('10000000-0000-0000-0000-00000000000d', 'f0000000-0000-0000-0000-000000000001', 'Blue'),
  ('10000000-0000-0000-0000-00000000000d', 'f0000000-0000-0000-0000-000000000002', '79030N'),
  ('10000000-0000-0000-0000-00000000000d', 'f0000000-0000-0000-0000-000000000003', 'Jubilee');
insert into public.item_photos (item_id, path, filename, is_cover) values
  ('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a/k.jpg', 'k.jpg', true),
  ('10000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-00000000000d/d.jpg', 'd.jpg', true);
insert into public.tags (owner_id, id, name, created_by) values
  ('00000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000001', 'Daily', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000001', '70000000-0000-0000-0000-000000000002', 'Travel', '00000000-0000-0000-0000-000000000001');
insert into public.item_tags (item_id, tag_id) values
  ('10000000-0000-0000-0000-00000000000a', '70000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '70000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '70000000-0000-0000-0000-000000000002');
insert into public.wear_log (item_id, worn_on, created_by) values
  ('10000000-0000-0000-0000-00000000000a', '2026-12-01', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '2026-12-01', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-00000000000d', '2026-12-02', '00000000-0000-0000-0000-000000000001');
insert into public.journal_entries (id, item_id, author_id, author_email, body) values
  ('e0000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Keep entry'),
  ('e0000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Drop entry');
insert into public.journal_sources (entry_id, item_id, kind, ref, created_by) values
  ('e0000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a', 'plaud', 'rec1', '00000000-0000-0000-0000-000000000001'),
  ('e0000000-0000-0000-0000-00000000000d', '10000000-0000-0000-0000-00000000000d', 'plaud', 'rec1', '00000000-0000-0000-0000-000000000001');
insert into public.item_valuations (item_id, amount, currency, as_of, source, created_by) values
  ('10000000-0000-0000-0000-00000000000d', 3900, 'USD', '2026-12-20', 'market', '00000000-0000-0000-0000-000000000001');
insert into public.attachments (item_id, path, filename) values
  ('10000000-0000-0000-0000-00000000000d', 'i/10000000-0000-0000-0000-00000000000d/a1000000-0000-0000-0000-000000000001', 'papers.jpg');
insert into storage.objects (bucket_id, name) values
  ('attachments', 'i/10000000-0000-0000-0000-00000000000d/a1000000-0000-0000-0000-000000000001'),
  ('watch-photos', '10000000-0000-0000-0000-00000000000d/d.jpg');
-- K has a source and warranty; D fills the rest.
update public.items set acquired_from = 'Dealer', warranty_ends = '2028-01-01'
  where id = '10000000-0000-0000-0000-00000000000a';
update public.items set acquired_from = 'Auction', departed_to = 'Friend', departed_on = '2026-12-10',
  included = array['box', 'papers'], next_service_due = '2030-01-01', warranty_ends = '2027-01-01'
  where id = '10000000-0000-0000-0000-00000000000d';

set local role authenticated;

-- Viewer can't merge.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.fails($q$select public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000d')$q$, 'viewer merge');

-- Editor: same item and cross-category are refused.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
select pg_temp.fails($q$select public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000a')$q$, 'same item');
select pg_temp.fails($q$select public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000b')$q$, 'cross-category');

-- Editor merges D into K: status and dial color from D, reference filled, bracelet kept.
select pg_temp.check(public.merge_items('10000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-00000000000d',
  '{"status": "drop", "fields": {"f0000000-0000-0000-0000-000000000001": "drop"}}') = '10000000-0000-0000-0000-00000000000a', 'returns the kept id');
select pg_temp.check(not exists (select from public.items where id = '10000000-0000-0000-0000-00000000000d'), 'duplicate deleted');
select pg_temp.check((select title = 'Keep' and status = 'sold' from public.items where id = '10000000-0000-0000-0000-00000000000a'), 'title kept, status taken');
select pg_temp.check((select value_text from public.item_values where item_id = '10000000-0000-0000-0000-00000000000a'
  and field_id = 'f0000000-0000-0000-0000-000000000001') = 'Blue', 'picked field taken from the duplicate');
select pg_temp.check((select value_text from public.item_values where item_id = '10000000-0000-0000-0000-00000000000a'
  and field_id = 'f0000000-0000-0000-0000-000000000002') = '79030N', 'empty field filled');
select pg_temp.check((select value_text from public.item_values where item_id = '10000000-0000-0000-0000-00000000000a'
  and field_id = 'f0000000-0000-0000-0000-000000000003') = 'Oyster', 'unpicked filled field kept');
select pg_temp.check((select count(*) from public.item_photos where item_id = '10000000-0000-0000-0000-00000000000a') = 2, 'photos moved');
select pg_temp.check((select count(*) from public.item_photos where item_id = '10000000-0000-0000-0000-00000000000a' and is_cover) = 1
  and (select path from public.item_photos where item_id = '10000000-0000-0000-0000-00000000000a' and is_cover) like '%/k.jpg', 'kept cover stays the cover');
select pg_temp.check((select count(*) from public.item_tags where item_id = '10000000-0000-0000-0000-00000000000a') = 2, 'tags unioned once');
select pg_temp.check((select count(*) from public.wear_log where item_id = '10000000-0000-0000-0000-00000000000a') = 2, 'wear days unioned once');
select pg_temp.check((select item_id from public.journal_entries where id = 'e0000000-0000-0000-0000-00000000000d') = '10000000-0000-0000-0000-00000000000a', 'journal moved');
select pg_temp.check((select count(*) from public.journal_sources where item_id = '10000000-0000-0000-0000-00000000000a' and ref = 'rec1') = 1, 'duplicate source kept once');
select pg_temp.check((select count(*) from public.item_valuations where item_id = '10000000-0000-0000-0000-00000000000a') = 1, 'valuation moved');
select pg_temp.check((select item_id from public.attachments where filename = 'papers.jpg') = '10000000-0000-0000-0000-00000000000a', 'attachment moved');
select pg_temp.check(exists (select from storage.objects where bucket_id = 'attachments'
  and name = 'i/10000000-0000-0000-0000-00000000000d/a1000000-0000-0000-0000-000000000001'), 'moved attachment file still readable');
select pg_temp.check((select acquired_from = 'Dealer' and warranty_ends = '2028-01-01' and departed_to = 'Friend'
  and departed_on = '2026-12-10' and included = array['box', 'papers'] and next_service_due = '2030-01-01'
  from public.items where id = '10000000-0000-0000-0000-00000000000a'), 'empty item details filled, set ones kept');
select pg_temp.check(exists (select from storage.objects where bucket_id = 'watch-photos'
  and name = '10000000-0000-0000-0000-00000000000d/d.jpg'), 'moved photo file still readable');

-- Connector sign-in with edit access can merge (it can't delete items directly).
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'c1000000-0000-0000-0000-000000000001');
select pg_temp.check(public.merge_items('10000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-0000000000d2') is not null, 'connector merge');
select pg_temp.check(not exists (select from public.items where id = '10000000-0000-0000-0000-0000000000d2'), 'connector duplicate deleted');

select '1..1' as tap
union all select 'ok 1 - Merge items';
rollback;
