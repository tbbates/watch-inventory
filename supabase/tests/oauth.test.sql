-- OAuth (MCP) tokens: journal writes, tags, new items and photos only, no deletes, owner rights only
-- for a client approved from a two-factor session. Rolled back.
begin;
set local storage.allow_delete_query = 'true';

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'OAuth test failed: %', description;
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

-- Refused by grant (error) or by policy (no rows): the survival checks decide.
create function pg_temp.attempt(statement text)
returns void language plpgsql as $$
begin
  execute statement;
exception when insufficient_privilege then null;
end;
$$;

-- client is null for a browser session.
create function pg_temp.sign_in(user_id uuid, email text, client uuid default null, aal text default 'aal1')
returns void language sql as $$
  select set_config('request.jwt.claims', (jsonb_build_object('sub', user_id, 'email', email,
    'role', 'authenticated', 'aal', aal) || case when client is null then '{}'::jsonb
    else jsonb_build_object('client_id', client) end)::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', now());
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  values (gen_random_uuid(), '00000000-0000-0000-0000-000000000001', 'Phone', 'totp', 'verified', now(), now());
insert into auth.oauth_clients (id, client_name, redirect_uris, grant_types, registration_type, client_type, token_endpoint_auth_method)
  values ('c1000000-0000-0000-0000-000000000001', 'Claude', 'https://claude.example.test/cb', 'authorization_code,refresh_token', 'dynamic', 'public', 'none'),
         ('c2000000-0000-0000-0000-000000000002', 'Other', 'https://other.example.test/cb', 'authorization_code,refresh_token', 'dynamic', 'public', 'none');
insert into auth.oauth_consents (id, user_id, client_id, scopes, granted_at) values
  (gen_random_uuid(), '00000000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001', 'email', now()),
  (gen_random_uuid(), '00000000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000002', 'email', now()),
  (gen_random_uuid(), '00000000-0000-0000-0000-000000000002', 'c1000000-0000-0000-0000-000000000001', 'email', now());

insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', 'member');
insert into public.categories (owner_id, id, name, position) values
  ('00000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000001', 'Alpha', 10),
  ('00000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000002', 'Beta', 11),
  ('00000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000003', 'Gamma', 12);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000002', 'viewer');
insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Speedmaster'),
  ('10000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000001', 'Submariner'),
  ('10000000-0000-0000-0000-0000000000b2', 'b0000000-0000-0000-0000-000000000002', 'Tank'),
  ('10000000-0000-0000-0000-0000000000c3', 'c0000000-0000-0000-0000-000000000003', 'Hidden');
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-0000000000fa', 'a0000000-0000-0000-0000-000000000001', 'Reference', 'text', 0);
insert into public.item_photos (id, item_id, path, filename, is_cover) values
  ('20000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1/one.jpg', 'one.jpg', false);
insert into public.journal_entries (id, item_id, author_id, author_email, body) values
  ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001',
    'owner@example.test', 'Bought it');
insert into public.tags (owner_id, id, name, created_by) values
  ('00000000-0000-0000-0000-000000000001', '60000000-0000-0000-0000-0000000000a1', 'serviced', '00000000-0000-0000-0000-000000000001');
insert into public.item_tags (item_id, tag_id) values
  ('10000000-0000-0000-0000-0000000000a1', '60000000-0000-0000-0000-0000000000a1');
insert into public.attachments (id, item_id, url, label) values
  ('40000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a1', 'https://example.test/manual', 'Manual');
insert into storage.objects (bucket_id, name) values
  ('watch-photos', '10000000-0000-0000-0000-0000000000a1/one.jpg');
insert into public.item_valuations (item_id, amount, currency, as_of, source, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', 5000, 'USD', '2026-01-01', 'market', '00000000-0000-0000-0000-000000000001');
update public.categories set tracks_accuracy = true where name = 'Alpha';
insert into public.wear_log (item_id, worn_on, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', '2026-12-01', '00000000-0000-0000-0000-000000000001');
insert into public.accuracy_checks (item_id, checked_on, seconds_per_day, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', '2026-12-01', 2, '00000000-0000-0000-0000-000000000001');
insert into public.service_records (item_id, serviced_on, work_done, created_by) values
  ('10000000-0000-0000-0000-0000000000a1', '2026-01-01', 'Overhaul', '00000000-0000-0000-0000-000000000001');
insert into public.blog_posts (id, slug, title, body) values
  ('50000000-0000-0000-0000-000000000001', 'first', 'First post', 'Hello');

set local role authenticated;

-- Member through Claude: editor on Alpha, viewer on Beta, nothing on Gamma.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test', 'c1000000-0000-0000-0000-000000000001');
select pg_temp.check((select count(*) = 3 from public.items), 'member token reads Alpha and Beta only');

create temp table made as select * from public.add_journal_text('10000000-0000-0000-0000-0000000000a1', null,
  'Regulated today', 'plaud', 'f_rec1', '2026-12-20T09:30:00Z', 'Morning notes');
select pg_temp.check((select changed from made), 'creates an entry from a recording');
select pg_temp.check((select created_at = '2026-12-20T09:30:00Z' and author_id = '00000000-0000-0000-0000-000000000002'
  from public.journal_entries where id = (select entry_id from made)), 'entry dated to the recording, authored by the member');
select pg_temp.check((select count(*) = 1 from public.journal_sources where ref = 'f_rec1'), 'source recorded');
select pg_temp.check((select entry_id = (select entry_id from made) and not changed
  from public.add_journal_text('10000000-0000-0000-0000-0000000000a1', null, 'Again', 'plaud', 'f_rec1', '2026-12-20T09:30:00Z', 'x')),
  'same recording on the same item returns the first entry');
select pg_temp.check((select changed from public.add_journal_text('10000000-0000-0000-0000-0000000000a2', null,
  'Also on the wrist', 'plaud', 'f_rec1', '2026-12-20T09:30:00Z', 'Morning notes')), 'same recording on another watch is a new entry');
select pg_temp.check((select count(*) = 2 from public.journal_sources where ref = 'f_rec1'), 'one source per watch');
create temp table nosource as select * from public.add_journal_text('10000000-0000-0000-0000-0000000000a1', null, 'No source');
select pg_temp.check((select created_at > '2026-12-21' from public.journal_entries where id = (select entry_id from nosource)),
  'without a source the entry is dated now');
create temp table dated as select * from public.add_journal_text('10000000-0000-0000-0000-0000000000a1', null, 'Dated',
  'plaud', 'f_rec2', '2026-12-20T09:30:00Z', null, '2026-11-01');
select pg_temp.check((select created_at = '2026-11-01' from public.journal_entries where id = (select entry_id from dated)),
  'explicit entry date wins');

select pg_temp.check((select changed from public.add_journal_text('10000000-0000-0000-0000-0000000000a1',
  (select entry_id from made), 'Second thought', 'plaud', 'f_rec3')), 'appends to an entry');
select pg_temp.check((select body = E'Regulated today\n\nSecond thought' from public.journal_entries where id = (select entry_id from made)),
  'append joins with a blank line');
select pg_temp.check((select not changed from public.add_journal_text('10000000-0000-0000-0000-0000000000a1',
  (select entry_id from made), 'Second thought', 'plaud', 'f_rec3')), 'repeat append with the same source changes nothing');
select pg_temp.fails($q$select public.add_journal_text('10000000-0000-0000-0000-0000000000a1', null, repeat('x', 12001))$q$,
  'entry over 12,000 characters');
select pg_temp.fails($q$select public.add_journal_text('10000000-0000-0000-0000-0000000000a1',
  (select entry_id from made), repeat('x', 11980))$q$, 'append past 12,000 characters');
select pg_temp.fails($q$select public.add_journal_text('10000000-0000-0000-0000-0000000000a2',
  (select entry_id from made), 'Wrong item')$q$, 'append to an entry of another item');
select pg_temp.fails($q$select public.add_journal_text('10000000-0000-0000-0000-0000000000a1', null, '  ')$q$, 'empty text');
select pg_temp.fails($q$select public.add_journal_text('10000000-0000-0000-0000-0000000000b2', null, 'Viewer')$q$, 'viewer category');
select pg_temp.fails($q$select public.add_journal_text('10000000-0000-0000-0000-0000000000c3', null, 'Hidden')$q$, 'hidden category');
select pg_temp.fails($q$insert into public.journal_sources (entry_id, item_id, kind, ref)
  values ('30000000-0000-0000-0000-0000000000a1', '10000000-0000-0000-0000-0000000000a2', 'plaud', 'f_x')$q$,
  'source pointing at an entry of another item');

-- Tags and links may be added.
select pg_temp.check((select count(*) = 1 from public.add_item_tags('10000000-0000-0000-0000-0000000000a1', array['from-claude'])),
  'member token adds tags');
insert into public.attachments (item_id, url, label) values ('10000000-0000-0000-0000-0000000000a1', 'https://example.test/x', 'X');

-- Items, values, photo rows and photos may be added where the member edits.
insert into public.items (id, category_id, title)
  values ('10000000-0000-0000-0000-0000000000a9', 'a0000000-0000-0000-0000-000000000001', 'Black Bay');
insert into public.item_values (item_id, field_id, value_text)
  values ('10000000-0000-0000-0000-0000000000a9', 'f0000000-0000-0000-0000-0000000000fa', '79030N');
insert into storage.objects (bucket_id, name) values ('watch-photos', '10000000-0000-0000-0000-0000000000a9/two.jpg');
insert into public.item_photos (item_id, path, filename)
  values ('10000000-0000-0000-0000-0000000000a9', '10000000-0000-0000-0000-0000000000a9/two.jpg', 'two.jpg');

-- Inbox photos: added and removed by the member's own token.
insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg');
insert into public.inbox_photos (path, filename, size)
  values ('00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg', 'dial.jpg', 1000);
insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a2.jpg');
delete from storage.objects where name = '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a2.jpg';
select pg_temp.check(not exists (select from storage.objects where name like '%a2.jpg'), 'token removes its own inbox file');
-- Attachments may be uploaded for editable items only.
insert into storage.objects (bucket_id, name)
  values ('attachments', 'i/10000000-0000-0000-0000-0000000000a1/a0000000-0000-0000-0000-0000000000a3');
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('attachments', 'i/10000000-0000-0000-0000-0000000000b2/a0000000-0000-0000-0000-0000000000a4')$q$, 'attachment for a viewer item');
select pg_temp.fails($q$select public.set_blog_image('50000000-0000-0000-0000-000000000001',
  '50000000-0000-0000-0000-000000000001/a0000000-0000-0000-0000-0000000000a5.jpg')$q$, 'member sets a blog image');

-- No deletes anywhere, no edits outside the journal.
select pg_temp.attempt(format('delete from %s where true', t)) from unnest(array['public.journal_entries',
  'public.journal_sources', 'public.item_tags', 'public.attachments', 'public.items', 'public.item_values', 'public.item_photos', 'public.item_valuations', 'public.service_records', 'public.wear_log', 'public.accuracy_checks', 'storage.objects']) t;
select pg_temp.attempt($q$update public.service_records set work_done = 'Changed' where true$q$);
select pg_temp.attempt($q$update public.items set next_service_due = '2030-01-01' where true$q$);
select pg_temp.attempt($q$update public.items set status = 'sold' where true$q$);
select pg_temp.attempt($q$update public.items set title = 'Renamed' where true$q$);
select pg_temp.attempt($q$update public.item_values set value_text = 'Changed' where true$q$);
select pg_temp.attempt($q$update public.item_photos set filename = 'changed.jpg' where true$q$);
select pg_temp.attempt($q$update storage.objects set name = name || '.x' where true$q$);
select pg_temp.fails($q$insert into public.items (category_id, title) values ('b0000000-0000-0000-0000-000000000002', 'New')$q$,
  'create item in a viewer category');
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('watch-photos', '10000000-0000-0000-0000-0000000000b2/x.jpg')$q$, 'photo for a viewer item');
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('blog-photos', '10000000-0000-0000-0000-0000000000a1/x.jpg')$q$, 'upload outside watch-photos');
select pg_temp.fails($q$insert into public.item_valuations (item_id, amount, currency, as_of, source)
  values ('10000000-0000-0000-0000-0000000000a1', 1, 'USD', '2026-01-01', 'market')$q$, 'add a valuation');
select pg_temp.fails($q$insert into public.service_records (item_id, serviced_on, work_done)
  values ('10000000-0000-0000-0000-0000000000a1', '2026-01-01', 'x')$q$, 'add a service record');
select pg_temp.fails($q$insert into public.wear_log (item_id, worn_on) values ('10000000-0000-0000-0000-0000000000a1', '2026-12-20')$q$, 'log wear');
select pg_temp.fails($q$insert into public.accuracy_checks (item_id, checked_on, seconds_per_day)
  values ('10000000-0000-0000-0000-0000000000a1', '2026-12-20', 1)$q$, 'add an accuracy check');
select pg_temp.fails($q$select public.set_item_cover('20000000-0000-0000-0000-0000000000a1')$q$, 'set cover');
select pg_temp.fails($q$select public.merge_tags('60000000-0000-0000-0000-0000000000a1', (select id from public.tags where name = 'from-claude'))$q$, 'merge tags');

reset role;
select pg_temp.check((select count(*) = 5 from public.journal_entries), 'journal entries survive');
select pg_temp.check((select count(*) = 4 from public.journal_sources), 'sources survive');
select pg_temp.check((select count(*) = 2 from public.item_tags), 'item tags survive');
select pg_temp.check((select count(*) = 2 from public.attachments), 'attachments survive');
select pg_temp.check((select count(*) = 1 from public.item_valuations), 'valuations survive');
select pg_temp.check((select count(*) = 1 from public.service_records where work_done = 'Overhaul'), 'service records survive unchanged');
select pg_temp.check(not exists (select from public.items where next_service_due is not null), 'service dates unchanged');
select pg_temp.check(not exists (select from public.items where status <> 'owned'), 'status unchanged');
select pg_temp.check((select count(*) = 1 from public.wear_log) and (select count(*) = 1 from public.accuracy_checks),
  'wear and accuracy survive');
select pg_temp.check((select count(*) = 5 from public.items where title <> 'Renamed'), 'items survive unrenamed, new item kept');
select pg_temp.check((select count(*) = 1 from public.item_values where value_text = '79030N'), 'values kept unchanged');
select pg_temp.check((select count(*) = 2 from public.item_photos where filename <> 'changed.jpg'), 'photo rows kept unchanged');
select pg_temp.check((select count(*) = 2 from storage.objects where bucket_id = 'watch-photos' and name not like '%.x'), 'storage objects survive unrenamed');
select pg_temp.check(not exists (select from storage.objects where bucket_id not in ('watch-photos', 'photo-inbox', 'attachments')),
  'no upload outside watch-photos, the inbox and attachments');
select pg_temp.check((select count(*) = 1 from storage.objects where bucket_id = 'attachments'), 'attachment upload kept');
set local role authenticated;

-- Owner through Claude: no owner rights until the client is approved at aal2.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'c1000000-0000-0000-0000-000000000001');
select pg_temp.check(watch_inventory_private.is_site_owner() is false, 'unapproved client gives no owner rights');
select pg_temp.check(public.has_owner_rights() is false, 'has_owner_rights agrees');
select pg_temp.check(not exists (select from public.items), 'unapproved owner token sees nothing');
select pg_temp.fails($q$select public.record_oauth_approval('c1000000-0000-0000-0000-000000000001')$q$, 'OAuth token approves itself');
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.fails($q$select public.record_oauth_approval('c1000000-0000-0000-0000-000000000001')$q$, 'approval at aal1');
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test', null, 'aal2');
select pg_temp.fails($q$select public.record_oauth_approval('c9000000-0000-0000-0000-000000000009')$q$, 'approval of an unknown client');
select public.record_oauth_approval('c1000000-0000-0000-0000-000000000001');
select public.record_oauth_approval('c1000000-0000-0000-0000-000000000001');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'c1000000-0000-0000-0000-000000000001');
select pg_temp.check(watch_inventory_private.is_site_owner(), 'approved client gives owner rights');
select pg_temp.check(public.has_owner_rights(), 'has_owner_rights agrees after approval');
select pg_temp.check((select count(*) = 5 from public.items), 'approved owner token reads every category');
select pg_temp.check((select changed from public.add_journal_text('10000000-0000-0000-0000-0000000000c3', null, 'Owner note')),
  'approved owner token writes the journal');
select pg_temp.attempt('delete from public.categories where true');
select pg_temp.fails($q$insert into public.categories (name, position) values ('New', 9)$q$, 'owner token creates category');
insert into storage.objects (bucket_id, name)
  values ('blog-photos', '50000000-0000-0000-0000-000000000001/a0000000-0000-0000-0000-0000000000a6.jpg');
select pg_temp.check(public.set_blog_image('50000000-0000-0000-0000-000000000001',
  '50000000-0000-0000-0000-000000000001/a0000000-0000-0000-0000-0000000000a6.jpg') is null, 'approved owner sets a blog image');
select pg_temp.fails($q$select public.set_blog_image('50000000-0000-0000-0000-000000000001', 'elsewhere/x.jpg')$q$,
  'blog image outside the post folder');
select pg_temp.attempt($q$update public.blog_posts set title = 'Changed' where true$q$);
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('category-icons', 'a0000000-0000-0000-0000-000000000001/x.png')$q$, 'owner token uploads a category icon');
select pg_temp.attempt($q$delete from storage.objects where bucket_id = 'blog-photos'$q$);
select pg_temp.attempt($q$update public.tags set name = 'renamed' where true$q$);
select pg_temp.fails($q$select public.restore_collection('{"version":2}', false)$q$, 'owner token restores');
select pg_temp.check((select count(*) = 3 from public.categories where name in ('Alpha', 'Beta', 'Gamma')), 'categories survive');
select pg_temp.check(not exists (select from public.tags where name = 'renamed'), 'tag not renamed');
select pg_temp.check((select title = 'First post' and image_path like '%a6.jpg' from public.blog_posts), 'only the blog image changed');
select pg_temp.check((select count(*) = 1 from storage.objects where bucket_id = 'blog-photos'), 'blog photo not deleted by token');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'c2000000-0000-0000-0000-000000000002');
select pg_temp.check(watch_inventory_private.is_site_owner() is false, 'another client is not approved');

-- Revoking consent in Supabase ends owner rights.
reset role;
update auth.oauth_consents set revoked_at = now() where client_id = 'c1000000-0000-0000-0000-000000000001'
  and user_id = '00000000-0000-0000-0000-000000000001';
set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'c1000000-0000-0000-0000-000000000001');
select pg_temp.check(watch_inventory_private.is_site_owner() is false, 'revoked consent ends owner rights');

-- Browser sessions keep deletes.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test', null, 'aal2');
delete from public.item_tags where tag_id = '60000000-0000-0000-0000-0000000000a1';
select pg_temp.check(not exists (select from public.item_tags where tag_id = '60000000-0000-0000-0000-0000000000a1'),
  'owner browser session still deletes');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe OAuth tokens';
rollback;
