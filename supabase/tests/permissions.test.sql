-- Runs against a migrated Supabase database. All fixtures are rolled back.
-- NOTE: rewritten for the multi-category model. Validate with `supabase test db`
-- against a local stack after applying 20261208000000_multi_category.sql.
begin;
set local storage.allow_delete_query = 'true';

create function pg_temp.check_permission(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Permission test failed: %', description;
  end if;
end;
$$;

create function pg_temp.denied(statement text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected permission denial: %', description;
exception when insufficient_privilege then
  null;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated')::text, true);
$$;

-- Users.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', now()),
  ('00000000-0000-0000-0000-000000000004', 'Unconfirmed@example.test', null),
  ('00000000-0000-0000-0000-000000000005', 'outsider@example.test', now()),
  ('00000000-0000-0000-0000-000000000006', 'new@example.test', now()),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', now());

-- Categories A, B, C each with one text field.
insert into public.categories (owner_id, id, name, position) values
  ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 0),
  ('00000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002', 'Beta', 1),
  ('00000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000003', 'Gamma', 2);
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-0000000000fa', 'a0000000-0000-0000-0000-000000000001', 'note', 'text', 0),
  ('f0000000-0000-0000-0000-0000000000fb', 'b0000000-0000-0000-0000-000000000002', 'note', 'text', 0),
  ('f0000000-0000-0000-0000-0000000000fc', 'c0000000-0000-0000-0000-000000000003', 'note', 'text', 0);

insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Alpha item'),
  ('10000000-0000-0000-0000-0000000000b2', 'b0000000-0000-0000-0000-000000000002', 'Beta item'),
  ('10000000-0000-0000-0000-0000000000c3', 'c0000000-0000-0000-0000-000000000003', 'Gamma item');

insert into public.item_photos (id, item_id, path, filename, is_cover) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1/one.jpg', 'one.jpg', true),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1/two.jpg', 'two.jpg', false),
  ('20000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-0000000000c3/gamma.jpg', 'gamma.jpg', false);

insert into public.journal_entries (item_id, author_id, author_email, body) values
  ('10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Owner entry'),
  ('10000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Beta entry');
insert into public.journal_entries (id, item_id, author_id, author_email, body) values
  ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Alpha dated'),
  ('30000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-000000000001', 'owner@example.test', 'Gamma entry');

-- Attachments: an item file in each category, a Beta category link, an Alpha journal image.
insert into public.attachments (id, item_id, entry_id, path, filename, url, category_id) values
  ('40000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', null, 'i/10000000-0000-0000-0000-0000000000a1/a', 'a.pdf', null, null),
  ('40000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-0000000000a1', '30000000-0000-0000-0000-0000000000a1', 'i/10000000-0000-0000-0000-0000000000a1/img', 'wrist.jpg', null, null),
  ('40000000-0000-0000-0000-0000000000b1', '10000000-0000-0000-0000-0000000000b2', null, 'i/10000000-0000-0000-0000-0000000000b2/b', 'b.pdf', null, null),
  ('40000000-0000-0000-0000-0000000000b2', null, null, null, null, 'https://example.test/beta', 'b0000000-0000-0000-0000-000000000002'),
  ('40000000-0000-0000-0000-0000000000c1', '10000000-0000-0000-0000-0000000000c3', null, 'i/10000000-0000-0000-0000-0000000000c3/c', 'c.pdf', null, null);

-- Owner and one member: editor on Alpha, viewer on Beta, no access to Gamma.
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', 'member'),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', 'member');
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002', 'auditor'),
  ('00000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-000000000002', 'auditor');

-- Tags: one only on Alpha, one only on Gamma, one shared by Alpha and Beta.
insert into public.tags (owner_id, id, name, created_by) values
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-0000000000a1', 'alpha-only', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-0000000000c3', 'gamma-only', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-0000000000ab', 'shared', '00000000-0000-0000-0000-000000000001');
insert into public.item_tags (item_id, tag_id) values
  ('10000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000a1'),
  ('10000000-0000-0000-0000-0000000000c3', '60000000-0000-0000-0000-0000000000c3'),
  ('10000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000ab'),
  ('10000000-0000-0000-0000-0000000000b2', '60000000-0000-0000-0000-0000000000ab');

-- Valuations: two on Alpha (newest by as-of date wins), one each on Beta and Gamma.
insert into public.item_valuations (id, item_id, amount, currency, as_of, source, created_by) values
  ('80000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', 1200, 'USD', '2026-06-01', 'appraisal', '00000000-0000-0000-0000-000000000001'),
  ('80000000-0000-0000-0000-0000000000a2', '10000000-0000-0000-0000-0000000000a1', 1000, 'USD', '2026-01-01', 'market', '00000000-0000-0000-0000-000000000001'),
  ('80000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-0000000000b2', 500, 'EUR', '2026-01-01', 'market', '00000000-0000-0000-0000-000000000001'),
  ('80000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-0000000000c3', 900, 'USD', '2026-01-01', 'market', '00000000-0000-0000-0000-000000000001');

-- Service records: one on Beta, one on Gamma.
insert into public.service_records (id, item_id, serviced_on, serviced_by, work_done, created_by) values
  ('90000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-0000000000b2', '2026-01-01', 'Shop', 'Overhaul', '00000000-0000-0000-0000-000000000001'),
  ('90000000-0000-0000-0000-0000000000c3', '10000000-0000-0000-0000-0000000000c3', '2026-01-01', 'Shop', 'Overhaul', '00000000-0000-0000-0000-000000000001');

-- Wear and accuracy. Alpha and Beta track accuracy; Gamma does not.
update public.categories set tracks_accuracy = true where name in ('Alpha', 'Beta');
insert into public.wear_log (item_id, worn_on, created_by) values
  ('10000000-0000-0000-0000-0000000000b2', '2026-12-01', '00000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-0000000000c3', '2026-12-01', '00000000-0000-0000-0000-000000000001');
insert into public.accuracy_checks (id, item_id, checked_on, seconds_per_day, created_by) values
  ('a1000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-0000000000b2', '2026-12-01', 3.5, '00000000-0000-0000-0000-000000000001');

-- Invites: unconfirmed (no match), new (editor on Alpha).
insert into public.collection_invites (invited_by, email) values ('00000000-0000-0000-0000-000000000001', 'unconfirmed@example.test'), ('00000000-0000-0000-0000-000000000001', 'new@example.test');
insert into public.invite_categories (invited_by, email, category_id, role) values
  ('00000000-0000-0000-0000-000000000001', 'new@example.test', 'a0000000-0000-0000-0000-000000000001', 'editor');

insert into public.blog_posts (slug, title, body, published_at, image_path, item_id) values
  ('published', 'Published', 'Public body', now(), 'published.jpg', '10000000-0000-0000-0000-0000000000a1'),
  ('draft', 'Draft', 'Draft body', null, 'draft.jpg', null);

insert into storage.objects (bucket_id, name) values
  ('watch-photos', '10000000-0000-0000-0000-0000000000a1/one.jpg'),
  ('watch-photos', '10000000-0000-0000-0000-0000000000c3/gamma.jpg'),
  ('attachments', 'i/10000000-0000-0000-0000-0000000000b2/b'), ('attachments', 'i/10000000-0000-0000-0000-0000000000c3/c'),
  ('blog-photos', 'published.jpg'), ('blog-photos', 'draft.jpg');

-- Anonymous.
set local role anon;
set local storage.operation = 'storage.object.get_authenticated';
select pg_temp.denied('select * from public.items', 'anonymous item reads');
select pg_temp.denied('select * from public.journal_entries', 'anonymous journal reads');
select pg_temp.denied('select * from public.member_categories', 'anonymous grant reads');
select pg_temp.denied('select * from public.item_valuations', 'anonymous valuation reads');
select pg_temp.denied('select * from public.service_records', 'anonymous service reads');
select pg_temp.denied('select * from public.reminder_log', 'anonymous reminder log reads');
select pg_temp.denied('select * from public.wear_log', 'anonymous wear reads');
select pg_temp.denied('select * from public.accuracy_checks', 'anonymous accuracy reads');
select pg_temp.denied('select * from public.due_reminders()', 'anonymous due reminders');
select pg_temp.denied('select * from public.item_current_valuations', 'anonymous current value reads');
select pg_temp.denied('select public.claim_collection_invite()', 'anonymous invite claims');
select pg_temp.denied($q$select public.set_item_cover('20000000-0000-0000-0000-000000000002')$q$, 'anonymous cover changes');
select pg_temp.check_permission((select array_agg(slug) from public.published_blog_posts) = array['published'],
  'anonymous readers see only published posts');

-- Outsider: confirmed but not invited.
set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000005', 'outsider@example.test');
select pg_temp.check_permission(public.claim_collection_invite() = 'member', 'a confirmed account gets its own empty collection');
select pg_temp.check_permission(not exists (select from public.items), 'outsider items are private');
select pg_temp.check_permission(not exists (select from public.categories), 'outsider categories are private');
select pg_temp.denied($q$insert into public.items (category_id, title) values ('a0000000-0000-0000-0000-000000000001', 'X')$q$,
  'outsider item creation');

-- Unconfirmed email cannot claim.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000004', 'unconfirmed@example.test');
select pg_temp.check_permission(public.claim_collection_invite() is null, 'unconfirmed email cannot claim an invite');

-- Invited user claims and receives the per-category grant.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000006', 'NEW@example.test');
select pg_temp.check_permission(public.claim_collection_invite() = 'member', 'email matching ignores case');
select pg_temp.check_permission(public.claim_collection_invite() = 'member', 'invite claim can be retried');
select pg_temp.check_permission(
  (select array_agg(name order by name) from public.categories) = array['Alpha'],
  'a claimed grant exposes only the granted category');
select pg_temp.check_permission((select count(*) from public.items) = 1, 'the new member sees only Alpha items');

-- Member: editor on Alpha, viewer on Beta, nothing on Gamma.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
select pg_temp.check_permission((select array_agg(name order by name) from public.categories) = array['Alpha', 'Beta'],
  'member sees only granted categories');
select pg_temp.check_permission((select count(*) from public.member_categories) = 2,
  'member reads own category grants');
select pg_temp.check_permission(not exists (select from public.member_categories
  where user_id <> '00000000-0000-0000-0000-000000000002'), 'member cannot read other grants');
select pg_temp.check_permission((select count(*) from public.items) = 2, 'member sees items only in granted categories');
select pg_temp.check_permission((select count(*) from public.journal_entries) = 3, 'member reads journal in granted categories');
insert into public.items (category_id, title) values ('a0000000-0000-0000-0000-000000000001', 'Editor add');
select pg_temp.denied($q$insert into public.items (category_id, title) values ('b0000000-0000-0000-0000-000000000002', 'Viewer add')$q$,
  'viewer cannot create items in a view-only category');
select pg_temp.denied($q$insert into public.items (category_id, title) values ('c0000000-0000-0000-0000-000000000003', 'No access')$q$,
  'member cannot create items in an ungranted category');
insert into public.item_values (item_id, field_id, value_text)
  values ('10000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000fa', 'hi');
select pg_temp.denied($q$insert into public.journal_entries (item_id, body)
  values ('10000000-0000-0000-0000-0000000000b2', 'Viewer entry')$q$, 'viewer cannot add journal entries');
insert into public.journal_entries (item_id, body) values ('10000000-0000-0000-0000-0000000000a1', 'Editor entry');
select pg_temp.check_permission(
  (select author_id = '00000000-0000-0000-0000-000000000002' and author_email = 'member@example.test'
   from public.journal_entries where body = 'Editor entry'), 'journal attribution defaults to the caller');
update public.journal_entries set body = 'Owner entry, edited' where body = 'Owner entry';
select pg_temp.check_permission((select count(*) from public.journal_entries where body = 'Owner entry, edited') = 1,
  'editor can edit any journal entry in a granted category');
update public.journal_entries set body = 'Viewer edit' where body = 'Beta entry';
select pg_temp.check_permission((select count(*) from public.journal_entries where body = 'Beta entry') = 1,
  'viewer cannot edit journal entries');
select pg_temp.denied($q$update public.journal_entries set author_email = 'x@example.test' where body = 'Editor entry'$q$,
  'journal authorship cannot be changed');
select pg_temp.denied($q$select public.set_item_cover('20000000-0000-0000-0000-0000000000c1')$q$,
  'member cannot set a cover in an ungranted category');
select public.set_item_cover(photo_id => '20000000-0000-0000-0000-000000000002');
select pg_temp.check_permission((select array_agg(path) from public.item_photos where is_cover) =
  array['10000000-0000-0000-0000-0000000000a1/two.jpg'], 'editor can set a cover in a granted category');
select pg_temp.denied($q$insert into storage.objects (bucket_id, name)
  values ('watch-photos', '10000000-0000-0000-0000-0000000000c3/x.jpg')$q$, 'member cannot upload into an ungranted item');
insert into storage.objects (bucket_id, name) values ('watch-photos', '10000000-0000-0000-0000-0000000000a1/x.jpg');
-- Upload "complete" reads the object before its item_photos row exists.
select pg_temp.check_permission(exists (select from storage.objects
  where name = '10000000-0000-0000-0000-0000000000a1/x.jpg'), 'editor can read a fresh upload');
select pg_temp.check_permission(not exists (select from storage.objects
  where name like '10000000-0000-0000-0000-0000000000c3/%'), 'member cannot read ungranted photos');
insert into public.item_photos (item_id, path, filename)
  values ('10000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1/x.jpg', 'x.jpg');
select pg_temp.check_permission(exists (select from public.item_photos
  where path = '10000000-0000-0000-0000-0000000000a1/x.jpg'), 'editor can record and read a photo');
select pg_temp.denied($q$insert into public.item_photos (item_id, path, filename)
  values ('10000000-0000-0000-0000-0000000000b2', '10000000-0000-0000-0000-0000000000b2/y.jpg', 'y.jpg')$q$,
  'viewer cannot record photos');
update public.item_photos set thumb_path = '10000000-0000-0000-0000-0000000000a1/x-thumb.webp'
  where path = '10000000-0000-0000-0000-0000000000a1/x.jpg';
select pg_temp.check_permission(exists (select from public.item_photos
  where thumb_path = '10000000-0000-0000-0000-0000000000a1/x-thumb.webp'), 'editor can add a thumbnail');
insert into storage.objects (bucket_id, name) values ('watch-photos', '10000000-0000-0000-0000-0000000000a1/x-thumb.webp');
delete from storage.objects where name = '10000000-0000-0000-0000-0000000000a1/x-thumb.webp';
select pg_temp.check_permission(not exists (select from storage.objects
  where name = '10000000-0000-0000-0000-0000000000a1/x-thumb.webp'), 'editor can delete a thumbnail file');
update public.item_photos set thumb_path = 'x.webp' where item_id = '10000000-0000-0000-0000-0000000000b2';
select pg_temp.check_permission(not exists (select from public.item_photos where thumb_path = 'x.webp'),
  'viewer cannot add a thumbnail');

-- Journal edits stay inside categories the member edits.
update public.journal_entries set body = 'Gamma edit' where id = '30000000-0000-0000-0000-0000000000c3';
reset role;
select pg_temp.check_permission((select body from public.journal_entries
  where id = '30000000-0000-0000-0000-0000000000c3') = 'Gamma entry', 'member cannot edit journal in an ungranted category');
set local role authenticated;
select pg_temp.denied($q$update public.journal_entries set item_id = '10000000-0000-0000-0000-0000000000b2'
  where id = '30000000-0000-0000-0000-0000000000a1'$q$, 'journal entries cannot move to another item');
select pg_temp.denied($q$update public.journal_entries set created_at = now()
  where id = '30000000-0000-0000-0000-0000000000a1'$q$, 'journal dates cannot be edited');

-- Attachments follow the owning category.
select pg_temp.check_permission((select array_agg(id::text order by id) from public.attachments) = array[
  '40000000-0000-0000-0000-0000000000a1', '40000000-0000-0000-0000-0000000000a2',
  '40000000-0000-0000-0000-0000000000b1', '40000000-0000-0000-0000-0000000000b2'],
  'member sees attachments only in granted categories');
insert into public.attachments (item_id, url) values ('10000000-0000-0000-0000-0000000000a1', 'https://example.test/a');
insert into public.attachments (category_id, url) values ('a0000000-0000-0000-0000-000000000001', 'https://example.test/cat');
insert into public.attachments (item_id, entry_id, url)
  values ('10000000-0000-0000-0000-0000000000a1', '30000000-0000-0000-0000-0000000000a1', 'https://example.test/entry');
select pg_temp.check_permission((select count(*) from public.attachments where url like 'https://example.test/%' and url <> 'https://example.test/beta') = 3,
  'editor can attach to an item, a category and a journal entry');
select pg_temp.denied($q$insert into public.attachments (item_id, url)
  values ('10000000-0000-0000-0000-0000000000b2', 'https://example.test/x')$q$, 'viewer cannot attach');
select pg_temp.denied($q$insert into public.attachments (item_id, url)
  values ('10000000-0000-0000-0000-0000000000c3', 'https://example.test/x')$q$, 'member cannot attach in an ungranted category');
select pg_temp.denied($q$insert into public.attachments (item_id, entry_id, url)
  values ('10000000-0000-0000-0000-0000000000a1', '30000000-0000-0000-0000-0000000000c3', 'https://example.test/x')$q$,
  'an attachment cannot point at another item''s journal entry');
update public.attachments set is_cover = true where id = '40000000-0000-0000-0000-0000000000a2';
select pg_temp.check_permission((select is_cover from public.attachments where id = '40000000-0000-0000-0000-0000000000a2'),
  'editor can set a journal image cover');
select pg_temp.denied($q$update public.attachments set path = 'i/10000000-0000-0000-0000-0000000000c3/c2'
  where id = '40000000-0000-0000-0000-0000000000a1'$q$, 'attachment paths cannot be edited');
delete from public.attachments where id = '40000000-0000-0000-0000-0000000000b1';
select pg_temp.check_permission(exists (select from public.attachments where id = '40000000-0000-0000-0000-0000000000b1'),
  'viewer cannot delete attachments');
delete from public.attachments where id = '40000000-0000-0000-0000-0000000000a1';
select pg_temp.check_permission(not exists (select from public.attachments where id = '40000000-0000-0000-0000-0000000000a1'),
  'editor can delete attachments');
insert into storage.objects (bucket_id, name) values ('attachments', 'i/10000000-0000-0000-0000-0000000000a1/new');
insert into storage.objects (bucket_id, name) values ('attachments', 'c/a0000000-0000-0000-0000-000000000001/new');
select pg_temp.denied($q$insert into storage.objects (bucket_id, name)
  values ('attachments', 'i/10000000-0000-0000-0000-0000000000b2/x')$q$, 'viewer cannot upload attachment files');
select pg_temp.denied($q$insert into storage.objects (bucket_id, name)
  values ('attachments', 'c/c0000000-0000-0000-0000-000000000003/x')$q$, 'member cannot upload into an ungranted category');
select pg_temp.denied($q$insert into storage.objects (bucket_id, name)
  values ('attachments', 'i/not-a-uuid/x')$q$, 'malformed attachment paths are refused');
select pg_temp.check_permission(exists (select from storage.objects
  where bucket_id = 'attachments' and name = 'i/10000000-0000-0000-0000-0000000000b2/b'), 'viewer can read attachment files');
select pg_temp.check_permission(not exists (select from storage.objects
  where bucket_id = 'attachments' and name like 'i/10000000-0000-0000-0000-0000000000c3/%'),
  'member cannot read attachment files in an ungranted category');

select pg_temp.denied($q$insert into public.blog_posts (slug, title, body) values ('member', 'Member', 'Body')$q$,
  'non-owner cannot create posts');
select pg_temp.denied($q$insert into public.categories (owner_id, name, position)
  values ('00000000-0000-0000-0000-000000000001', 'New', 9)$q$, 'a member cannot create a category for someone else');

-- Tags as the member (editor on Alpha, viewer on Beta).
select pg_temp.check_permission((select array_agg(name order by name) from public.tags) = array['alpha-only', 'shared'],
  'member sees only tags on items they can see');
create temp table added on commit drop as
  select * from public.add_item_tags('10000000-0000-0000-0000-0000000000a1', array['Gamma-Only', '  New   tag ', 'shared']);
grant select on added to authenticated;
select pg_temp.check_permission((select array_agg(name || ':' || created order by name) from added)
  = array['gamma-only:false', 'New tag:true', 'shared:false'], 'editor adds tags, reusing names case-insensitively');
select pg_temp.check_permission((select count(*) from public.add_item_tags('10000000-0000-0000-0000-0000000000a1', array['shared'])) = 1
  and (select count(*) from public.item_tags where item_id = '10000000-0000-0000-0000-0000000000a1') = 4, 'adding a tag twice changes nothing');
select pg_temp.check_permission(exists (select from public.tags where name = 'gamma-only'),
  'a tag becomes visible once it is on an item the member can see');
delete from public.item_tags where item_id = '10000000-0000-0000-0000-0000000000a1'
  and tag_id = (select tag_id from added where name = 'New tag');
select pg_temp.check_permission(not exists (select from public.tags where name = 'New tag'),
  'an unused tag belongs to the category owner, not the editor who made it');
select pg_temp.denied($q$select public.add_item_tags('10000000-0000-0000-0000-0000000000b2', array['x'])$q$, 'viewer cannot tag items');
select pg_temp.denied($q$select public.add_item_tags('10000000-0000-0000-0000-0000000000c3', array['x'])$q$, 'member cannot tag ungranted items');
select pg_temp.denied($q$insert into public.tags (name) values ('direct')$q$, 'tags are not inserted directly');
select pg_temp.denied($q$insert into public.item_tags (item_id, tag_id)
  values ('10000000-0000-0000-0000-0000000000b2', '60000000-0000-0000-0000-0000000000a1')$q$, 'viewer cannot attach tags directly');
delete from public.item_tags where item_id = '10000000-0000-0000-0000-0000000000b2';
update public.tags set name = 'renamed' where name = 'shared';
delete from public.tags where name = 'alpha-only';
select pg_temp.denied($q$select public.merge_tags('60000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000ab')$q$,
  'only the owner merges tags');
reset role;
select pg_temp.check_permission((select count(*) from public.item_tags where item_id = '10000000-0000-0000-0000-0000000000b2') = 1
  and exists (select from public.tags where name = 'shared') and exists (select from public.tags where name = 'alpha-only'),
  'non-owners cannot remove view-only tags, rename or delete tags');
set local role authenticated;

-- Valuations as the member (editor on Alpha, viewer on Beta).
select pg_temp.check_permission((select count(*) from public.item_valuations) = 3, 'member sees valuations in granted categories only');
select pg_temp.check_permission((select array_agg(amount::text order by item_id) from public.item_current_valuations)
  = array['1200.00', '500.00'], 'current value is the newest by as-of date, Gamma hidden');
insert into public.item_valuations (item_id, amount, currency, as_of, source, note)
  values ('10000000-0000-0000-0000-0000000000a1', 1100, 'USD', '2026-03-01', 'market', 'Older check');
select pg_temp.check_permission((select created_by from public.item_valuations where note = 'Older check')
  = '00000000-0000-0000-0000-000000000002', 'editor adds a valuation, credited to them');
select pg_temp.check_permission((select amount from public.item_current_valuations where item_id = '10000000-0000-0000-0000-0000000000a1')
  = 1200, 'a value added with an older date does not become current');
select pg_temp.denied($q$insert into public.item_valuations (item_id, amount, currency, as_of, source, created_by)
  values ('10000000-0000-0000-0000-0000000000a1', 1, 'USD', '2026-01-01', 'market', '00000000-0000-0000-0000-000000000001')$q$,
  'created_by cannot be set');
select pg_temp.denied($q$insert into public.item_valuations (item_id, amount, currency, as_of, source)
  values ('10000000-0000-0000-0000-0000000000b2', 1, 'EUR', '2026-01-01', 'market')$q$, 'viewer cannot add valuations');
select pg_temp.denied($q$insert into public.item_valuations (item_id, amount, currency, as_of, source)
  values ('10000000-0000-0000-0000-0000000000c3', 1, 'USD', '2026-01-01', 'market')$q$, 'member cannot value ungranted items');
select pg_temp.denied($q$update public.item_valuations set amount = 1 where true$q$, 'valuations are never updated');
delete from public.item_valuations where id = '80000000-0000-0000-0000-0000000000b2';
delete from public.item_valuations where id = '80000000-0000-0000-0000-0000000000a2';
reset role;
select pg_temp.check_permission(exists (select from public.item_valuations where id = '80000000-0000-0000-0000-0000000000b2')
  and not exists (select from public.item_valuations where id = '80000000-0000-0000-0000-0000000000a2'),
  'editor deletes Alpha valuations, viewer cannot delete Beta ones');
set local role authenticated;

-- Service as the member (editor on Alpha, viewer on Beta).
select pg_temp.check_permission((select array_agg(id::text) from public.service_records) = array['90000000-0000-0000-0000-0000000000b2'],
  'member sees service records in granted categories only');
insert into public.service_records (item_id, serviced_on, serviced_by, cost, currency, work_done, accuracy_spd)
  values ('10000000-0000-0000-0000-0000000000a1', '2026-02-01', 'Me', 120, 'USD', 'Gasket', -1.5);
select pg_temp.check_permission((select created_by from public.service_records where work_done = 'Gasket')
  = '00000000-0000-0000-0000-000000000002', 'editor adds a service record, credited to them');
update public.service_records set work_done = 'Gasket and crystal' where work_done = 'Gasket';
select pg_temp.check_permission(exists (select from public.service_records where work_done = 'Gasket and crystal'),
  'editor edits a service record');
update public.items set next_service_due = '2027-01-01', warranty_ends = '2028-01-01' where id = '10000000-0000-0000-0000-0000000000a1';
select pg_temp.check_permission((select next_service_due = '2027-01-01' and warranty_ends = '2028-01-01' from public.items
  where id = '10000000-0000-0000-0000-0000000000a1'), 'editor sets service and warranty dates');
select pg_temp.denied($q$insert into public.service_records (item_id, serviced_on, work_done, created_by)
  values ('10000000-0000-0000-0000-0000000000a1', '2026-01-01', 'x', '00000000-0000-0000-0000-000000000001')$q$, 'service created_by cannot be set');
select pg_temp.denied($q$insert into public.service_records (item_id, serviced_on, work_done)
  values ('10000000-0000-0000-0000-0000000000b2', '2026-01-01', 'x')$q$, 'viewer cannot add service records');
select pg_temp.denied($q$insert into public.service_records (item_id, serviced_on, work_done)
  values ('10000000-0000-0000-0000-0000000000c3', '2026-01-01', 'x')$q$, 'member cannot add service in ungranted categories');
update public.service_records set work_done = 'changed' where id = '90000000-0000-0000-0000-0000000000b2';
delete from public.service_records where id = '90000000-0000-0000-0000-0000000000b2';
update public.items set next_service_due = '2027-01-01' where id = '10000000-0000-0000-0000-0000000000b2';
select pg_temp.denied('select * from public.reminder_log', 'members cannot read the reminder log');
-- Wear and accuracy as the member.
select pg_temp.check_permission((select array_agg(item_id::text) from public.wear_log) = array['10000000-0000-0000-0000-0000000000b2'],
  'member sees wear in granted categories only');
insert into public.wear_log (item_id, worn_on) values ('10000000-0000-0000-0000-0000000000a1', '2026-12-20');
insert into public.wear_log (item_id, worn_on) values ('10000000-0000-0000-0000-0000000000a1', '2026-12-20') on conflict do nothing;
select pg_temp.check_permission((select count(*) = 1 and bool_and(created_by = '00000000-0000-0000-0000-000000000002')
  from public.wear_log where item_id = '10000000-0000-0000-0000-0000000000a1'), 'editor logs wear once per day, credited to them');
select pg_temp.denied($q$insert into public.wear_log (item_id, worn_on) values ('10000000-0000-0000-0000-0000000000b2', '2026-12-20')$q$,
  'viewer cannot log wear');
select pg_temp.denied($q$insert into public.wear_log (item_id, worn_on) values ('10000000-0000-0000-0000-0000000000c3', '2026-12-20')$q$,
  'member cannot log wear in ungranted categories');
delete from public.wear_log where item_id = '10000000-0000-0000-0000-0000000000b2';
insert into public.accuracy_checks (item_id, checked_on, seconds_per_day, note)
  values ('10000000-0000-0000-0000-0000000000a1', '2026-12-20', -2.5, 'Timegrapher');
select pg_temp.check_permission((select count(*) = 1 from public.accuracy_checks where item_id = '10000000-0000-0000-0000-0000000000a1'),
  'editor adds accuracy checks');
select pg_temp.denied($q$insert into public.accuracy_checks (item_id, checked_on, seconds_per_day)
  values ('10000000-0000-0000-0000-0000000000b2', '2026-12-20', 1)$q$, 'viewer cannot add accuracy checks');
update public.categories set tracks_accuracy = false where true; -- RLS leaves categories to the owner
update public.categories set today_action = 'Fished with it today' where true;
delete from public.accuracy_checks where id = 'a1000000-0000-0000-0000-0000000000b2';
reset role;
select pg_temp.check_permission(exists (select from public.wear_log where item_id = '10000000-0000-0000-0000-0000000000b2')
  and exists (select from public.accuracy_checks where id = 'a1000000-0000-0000-0000-0000000000b2')
  and (select tracks_accuracy from public.categories where name = 'Alpha')
  and not exists (select from public.categories where today_action is not null),
  'viewer cannot delete wear or accuracy; member cannot change category flags or action text');
set local role authenticated;

-- Status and provenance.
select pg_temp.check_permission((select status = 'owned' and included = '{}' from public.items
  where id = '10000000-0000-0000-0000-0000000000a1'), 'items start owned with an empty checklist');
update public.items set status = 'sold', acquired_from = 'Dealer', departed_to = 'Buyer', departed_on = '2026-12-01',
  included = array['box', 'papers'] where id = '10000000-0000-0000-0000-0000000000a1';
select pg_temp.check_permission((select status = 'sold' and included = array['box', 'papers'] and departed_to = 'Buyer'
  from public.items where id = '10000000-0000-0000-0000-0000000000a1'), 'editor sets status, provenance and checklist');
do $$ begin
  update public.items set status = 'lost' where id = '10000000-0000-0000-0000-0000000000a1';
  raise exception 'Permission test failed: unknown status accepted';
exception when check_violation then null;
end $$;
do $$ begin
  update public.items set included = array['warranty'] where id = '10000000-0000-0000-0000-0000000000a1';
  raise exception 'Permission test failed: unknown checklist entry accepted';
exception when check_violation then null;
end $$;
update public.items set status = 'gifted' where id = '10000000-0000-0000-0000-0000000000b2';
select pg_temp.denied('select * from public.due_reminders()', 'members cannot list due reminders');
reset role;
select pg_temp.check_permission((select work_done = 'Overhaul' from public.service_records where id = '90000000-0000-0000-0000-0000000000b2')
  and (select next_service_due is null from public.items where id = '10000000-0000-0000-0000-0000000000b2'),
  'viewer cannot edit or delete Beta service records or dates');
select pg_temp.check_permission((select status = 'owned' from public.items where id = '10000000-0000-0000-0000-0000000000b2'),
  'viewer cannot change status');
set local role authenticated;

-- Viewer of Beta only: never sees tag names used only elsewhere.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.check_permission((select array_agg(name order by name) from public.tags) = array['shared'],
  'a Beta viewer sees only tags on Beta items');
select pg_temp.check_permission((select array_agg(item_id::text) from public.item_tags) = array['10000000-0000-0000-0000-0000000000b2'],
  'a Beta viewer sees only Beta item tags');
select pg_temp.check_permission((select array_agg(id::text) from public.item_valuations) = array['80000000-0000-0000-0000-0000000000b2'],
  'a Beta viewer sees only Beta valuations');

-- Owner sees and manages everything.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
-- Migrations seed five categories, so count only the fixtures.
select pg_temp.check_permission((select count(*) from public.categories where name in ('Alpha', 'Beta', 'Gamma')) = 3,
  'owner sees all categories');
select pg_temp.check_permission((select count(*) from public.items) >= 3, 'owner sees all items');
select pg_temp.check_permission((select count(*) from public.members) = 4, 'owner can read the roster');
select pg_temp.check_permission((select item_id from public.blog_posts where slug = 'published') =
  '10000000-0000-0000-0000-0000000000a1', 'owner can read the private blog association');
insert into public.categories (owner_id, id, name, position) values ('00000000-0000-0000-0000-000000000001', 'd0000000-0000-0000-0000-000000000004', 'Delta', 3);
delete from public.categories where id = 'd0000000-0000-0000-0000-000000000004';
select pg_temp.check_permission(not exists (select from public.categories where name = 'Delta'),
  'owner can add and remove categories');
select pg_temp.check_permission((select count(*) from public.tags) = 4, 'owner sees every tag');
update public.tags set name = 'Everywhere' where name = 'shared';
select public.merge_tags('60000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000ab');
select pg_temp.check_permission(not exists (select from public.tags where name = 'alpha-only')
  and (select count(*) from public.item_tags where tag_id = '60000000-0000-0000-0000-0000000000ab') = 2,
  'owner renames and merges tags');
select pg_temp.check_permission((select count(*) from public.item_current_valuations) = 3, 'owner sees every current value');
do $$ begin
  insert into public.accuracy_checks (item_id, checked_on, seconds_per_day)
    values ('10000000-0000-0000-0000-0000000000c3', '2026-12-20', 1);
  raise exception 'Permission test failed: accuracy accepted where the category does not track it';
exception when insufficient_privilege then null;
end $$;
update public.categories set tracks_accuracy = true where name = 'Gamma';
insert into public.accuracy_checks (item_id, checked_on, seconds_per_day) values ('10000000-0000-0000-0000-0000000000c3', '2026-12-20', 1);
select pg_temp.check_permission(exists (select from public.accuracy_checks where item_id = '10000000-0000-0000-0000-0000000000c3'),
  'owner turns on accuracy tracking, then checks can be added');
delete from public.tags where name = 'gamma-only';
select pg_temp.check_permission(not exists (select from public.item_tags where tag_id = '60000000-0000-0000-0000-0000000000c3'),
  'owner deletes a tag and its uses');
delete from public.items where id = '10000000-0000-0000-0000-0000000000c3';
select pg_temp.check_permission(not exists (select from public.item_valuations where id = '80000000-0000-0000-0000-0000000000c3')
  and not exists (select from public.service_records where id = '90000000-0000-0000-0000-0000000000c3'),
  'deleting an item removes its valuations and service records');

-- TAP output for supabase test db (pg_prove). An assertion raises on failure.
-- Sign-up is by invitation only once the collection has members.
reset role;
select pg_temp.denied($q$insert into auth.users (id, email)
  values ('00000000-0000-0000-0000-000000000007', 'stranger@example.test')$q$, 'uninvited sign-up is refused');
insert into public.collection_invites (invited_by, email) values ('00000000-0000-0000-0000-000000000001', 'later@example.test');
insert into auth.users (id, email) values ('00000000-0000-0000-0000-000000000008', 'Later@example.test');
select pg_temp.check_permission(exists (select from auth.users where email = 'Later@example.test'),
  'invited sign-up is allowed, ignoring case');

-- Once the owner has a verified authenticator, owner rights need an aal2 session.
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000001', 'Phone', 'totp', 'verified', now(), now());
set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check_permission(not exists (select from public.categories),
  'owner with an authenticator gets no owner rights at aal1');
select pg_temp.denied($q$insert into public.categories (name, position) values ('Aal1', 9)$q$,
  'owner at aal1 cannot create categories');
select pg_temp.check_permission(watch_inventory_private.is_site_owner() is false, 'is_site_owner is false, not null, at aal1');
select pg_temp.denied($q$select public.restore_collection('{"version":2}', false)$q$, 'owner at aal1 cannot restore');
select set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-0000-0000-000000000001',
  'email', 'owner@example.test', 'role', 'authenticated', 'aal', 'aal2')::text, true);
select pg_temp.check_permission((select count(*) from public.categories where name in ('Alpha', 'Beta', 'Gamma')) = 3,
  'owner at aal2 keeps owner rights');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe database permissions';
rollback;
