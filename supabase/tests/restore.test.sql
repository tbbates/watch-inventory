-- Round trip: snapshot fixtures as a v2 manifest, empty the collection, restore.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Restore test failed: %', description;
  end if;
end;
$$;

create function pg_temp.fails(statement text, state text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected failure: %', description;
exception when others then
  if sqlstate <> state then
    raise exception 'Restore test failed: % (got % %)', description, sqlstate, sqlerrm;
  end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated')::text, true);
$$;

-- Every table in the backup, as the export writes it.
create function pg_temp.snapshot()
returns jsonb language sql as $$
  select jsonb_build_object('version', 2,
    'categories', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.categories t),
    'fields', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.category_fields t),
    'items', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.items t),
    'values', (select coalesce(jsonb_agg(to_jsonb(t) order by item_id, field_id), '[]') from public.item_values t),
    'valuations', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.item_valuations t),
    'service', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.service_records t),
    'wear', (select coalesce(jsonb_agg(to_jsonb(t) order by item_id, worn_on), '[]') from public.wear_log t),
    'accuracy', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.accuracy_checks t),
    'tags', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.tags t),
    'item_tags', (select coalesce(jsonb_agg(to_jsonb(t) order by item_id, tag_id), '[]') from public.item_tags t),
    'item_parts', (select coalesce(jsonb_agg(to_jsonb(t) order by setup_id, part_id), '[]') from public.item_parts t),
    'photos', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.item_photos t),
    'journal', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.journal_entries t),
    'journal_sources', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.journal_sources t),
    'attachments', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.attachments t),
    'blog_posts', (select coalesce(jsonb_agg(to_jsonb(t) order by id), '[]') from public.blog_posts t),
    'members', (select coalesce(jsonb_agg(to_jsonb(t) order by user_id), '[]') from public.members t),
    'member_categories', (select coalesce(jsonb_agg(to_jsonb(t) order by user_id, category_id), '[]') from public.member_categories t),
    'collection_invites', (select coalesce(jsonb_agg(to_jsonb(t) order by email), '[]') from public.collection_invites t),
    'invite_categories', (select coalesce(jsonb_agg(to_jsonb(t) order by email, category_id), '[]') from public.invite_categories t));
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', 'member');

-- Fixtures replace the seeded categories so the snapshot holds only them.
delete from public.categories;
insert into public.categories (owner_id, id, name, position, icon_path, icon_title, hide_name, tracks_accuracy) values
  ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 0, 'a0000000-0000-0000-0000-000000000001/aaaaaaaa-0000-0000-0000-000000000001.png', 'A', true, true);
insert into public.category_fields (id, category_id, label, field_type, options, position, required) values
  ('f0000000-0000-0000-0000-0000000000fa', 'a0000000-0000-0000-0000-000000000001', 'Metal', 'select', '{Gold,Steel}', 0, true);
insert into public.items (id, category_id, title, created_at, next_service_due, warranty_ends,
  status, acquired_from, departed_to, departed_on, included) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Alpha item', '2026-01-02T03:04:05Z',
   '2027-05-01', '2028-06-01', 'loaned', 'Dealer', 'Friend', '2026-11-01', array['box', 'service_cards']),
  ('10000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000001', 'Alpha setup', '2026-01-03T03:04:05Z',
   null, null, 'owned', null, null, null, '{}');
insert into public.item_parts (setup_id, part_id, created_at) values
  ('10000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-0000000000a1', '2026-01-04T00:00:00Z');
insert into public.wear_log (item_id, worn_on, created_by, created_at) values
  ('10000000-0000-0000-0000-0000000000a1', '2026-12-01', '00000000-0000-0000-0000-000000000002', '2026-12-01T20:00:00Z');
insert into public.accuracy_checks (id, item_id, checked_on, seconds_per_day, note, created_by, created_at) values
  ('a1000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1', '2026-12-02', -1.5, 'Bench',
   '00000000-0000-0000-0000-000000000002', '2026-12-02T09:00:00Z');
insert into public.service_records (id, item_id, serviced_on, serviced_by, cost, currency, work_done, accuracy_spd, created_by, created_at) values
  ('90000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1', '2026-03-01', 'Shop', 450, 'USD',
   'Full service', 2.5, '00000000-0000-0000-0000-000000000002', '2026-03-02T00:00:00Z');
insert into public.item_values (item_id, field_id, value_text)
  values ('10000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000fa', 'Gold');
insert into public.item_valuations (id, item_id, amount, currency, as_of, source, note, created_by, created_at) values
  ('80000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1', 4200.50, 'CHF', '2026-04-05', 'appraisal',
   'Insurance appraisal', '00000000-0000-0000-0000-000000000002', '2026-04-06T07:08:09Z');
insert into public.tags (owner_id, id, name, created_by) values
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-000000000001', 'Serviced', '00000000-0000-0000-0000-000000000002');
insert into public.item_tags (item_id, tag_id) values ('10000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-000000000001');
insert into public.item_photos (id, item_id, path, filename, is_cover, thumb_path) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1',
   '10000000-0000-0000-0000-0000000000a1/bbbbbbbb-0000-0000-0000-000000000001.jpg', 'one.jpg', true,
   '10000000-0000-0000-0000-0000000000a1/bbbbbbbb-0000-0000-0000-000000000002.webp');
insert into public.journal_entries (id, item_id, author_id, author_email, body, created_at) values
  ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1',
   '00000000-0000-0000-0000-000000000002', 'member@example.test', 'Member entry', '2026-02-03T04:05:06Z');
insert into public.journal_sources (id, entry_id, item_id, kind, ref, recorded_at, title, created_by) values
  ('70000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1',
   'plaud', 'f_1', '2026-02-03T04:05:06Z', 'Bench', '00000000-0000-0000-0000-000000000002');
insert into public.attachments (id, item_id, entry_id, path, filename, is_cover) values
  ('40000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1', '30000000-0000-0000-0000-000000000001',
   'i/10000000-0000-0000-0000-0000000000a1/cccccccc-0000-0000-0000-000000000001', 'wrist.jpg', true);
insert into public.attachments (id, category_id, url, label) values
  ('40000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'https://example.test/manual', 'Manual');
insert into public.blog_posts (id, slug, title, body, published_at, image_path, item_id, discussion_enabled) values
  ('50000000-0000-0000-0000-000000000001', 'first', 'First', 'Body', '2026-03-04T05:06:07Z',
   '50000000-0000-0000-0000-000000000001/dddddddd-0000-0000-0000-000000000001.jpg', '10000000-0000-0000-0000-0000000000a1', true);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor');
insert into public.collection_invites (invited_by, email) values ('00000000-0000-0000-0000-000000000001', 'invited@example.test');
insert into public.invite_categories (invited_by, email, category_id, role)
  values ('00000000-0000-0000-0000-000000000001', 'invited@example.test', 'a0000000-0000-0000-0000-000000000001', 'viewer');

create function pg_temp.strip(rows jsonb, key text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(r - key), '[]') from jsonb_array_elements(rows) r;
$$;
create temp table expected as select pg_temp.snapshot() as manifest;
-- A grant whose account no longer exists should come back as an invite.
create temp table backup as select manifest
  || jsonb_build_object('member_categories', manifest -> 'member_categories' || jsonb_build_array(jsonb_build_object(
       'user_id', '00000000-0000-0000-0000-000000000009', 'category_id', 'a0000000-0000-0000-0000-000000000001', 'role', 'viewer')))
  || jsonb_build_object('members', manifest -> 'members' || jsonb_build_array(jsonb_build_object(
       'user_id', '00000000-0000-0000-0000-000000000009', 'email', 'Gone@example.test', 'role', 'member')))
  -- Backups made before multi-collection have no owner columns.
  || jsonb_build_object('categories', pg_temp.strip(manifest -> 'categories', 'owner_id'),
       'tags', pg_temp.strip(manifest -> 'tags', 'owner_id'),
       'collection_invites', pg_temp.strip(manifest -> 'collection_invites', 'invited_by'),
       'invite_categories', pg_temp.strip(manifest -> 'invite_categories', 'invited_by'))
  as manifest from expected;
grant select on expected, backup to authenticated;

set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
select pg_temp.fails('select public.restore_collection((select manifest from backup), false)', '23505',
  'a member cannot restore over another collection');
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.fails('select public.restore_collection((select manifest from backup), false)', '55000',
  'restore refuses a non-empty collection');
select pg_temp.fails($q$select public.restore_collection('{"version":1}', false)$q$, '22023',
  'restore refuses other manifest versions');

-- Empty the collection, leaving one empty category, like a fresh project's seeds.
reset role;
delete from public.blog_posts;
delete from public.categories;
delete from public.collection_invites; -- the tag stays behind, unused
insert into public.categories (owner_id, name, position) values ('00000000-0000-0000-0000-000000000001', 'Seeded', 0);
set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');

create temp table dry as select public.restore_collection((select manifest from backup), false) as r;
select pg_temp.check((select r ->> 'applied' from dry) = 'false', 'dry run reports not applied');
select pg_temp.check((select (r ->> 'journal_sources')::int = 1 from dry), 'dry run counts journal sources');
select pg_temp.check((select (r ->> 'tags')::int = 1 and (r ->> 'item_tags')::int = 1 from dry), 'dry run counts tags');
select pg_temp.check((select (r ->> 'valuations')::int = 1 from dry), 'dry run counts valuations');
select pg_temp.check((select (r ->> 'service')::int = 1 from dry), 'dry run counts service records');
select pg_temp.check((select (r ->> 'wear')::int = 1 and (r ->> 'accuracy')::int = 1 from dry), 'dry run counts wear and accuracy');
select pg_temp.check((select (r ->> 'item_parts')::int = 1 from dry), 'dry run counts item parts');
select pg_temp.check((select (r ->> 'items')::int = 2 and (r ->> 'attachments')::int = 2 and (r ->> 'journal')::int = 1
  and (r ->> 'grants_restored')::int = 1 and (r ->> 'grants_as_invites')::int = 1 from dry), 'dry run counts');
select pg_temp.check((select r -> 'removed_categories' = '["Seeded"]' from dry), 'dry run lists replaced categories');
select pg_temp.check((select array_agg(name) from public.categories) = array['Seeded'], 'dry run changes nothing');
select pg_temp.check(not exists (select from public.items), 'dry run inserts nothing');

create temp table done as select public.restore_collection((select manifest from backup), true) as r;
select pg_temp.check((select r ->> 'applied' from done) = 'true', 'restore reports applied');

reset role;
select pg_temp.check((select pg_temp.snapshot()
  - 'collection_invites' - 'invite_categories' = manifest - 'collection_invites' - 'invite_categories' from expected),
  'restored rows match the backup');
select pg_temp.check((select array_agg(email order by email) from public.collection_invites)
  = array['gone@example.test', 'invited@example.test'], 'invites restored, missing account becomes an invite');
select pg_temp.check((select array_agg(email || ':' || role order by email) from public.invite_categories)
  = array['gone@example.test:viewer', 'invited@example.test:viewer'], 'invite grants restored');

-- An older backup without status or checklist restores items as owned, empty checklist.
delete from public.blog_posts;
delete from public.categories;
delete from public.collection_invites;
delete from public.member_categories;
set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select public.restore_collection(jsonb_build_object('version', 2,
  'categories', jsonb_build_array((select manifest -> 'categories' -> 0 from expected) - 'tracks_accuracy'),
  'items', jsonb_build_array((select manifest -> 'items' -> 0 from expected) - 'status' - 'included'
    - 'acquired_from' - 'departed_to' - 'departed_on')), true);
reset role;
select pg_temp.check((select status = 'owned' and included = '{}' and acquired_from is null from public.items),
  'old backups restore as owned');
select pg_temp.check((select not tracks_accuracy from public.categories), 'old backups restore categories without accuracy tracking');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe restore round trip';
rollback;
