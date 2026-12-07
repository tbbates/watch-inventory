-- Runs against a migrated Supabase database. All fixtures are rolled back.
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

select pg_temp.check_permission(to_regclass('public.published_blog_posts') is not null,
  'public blog projection exists');

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', now()),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', now()),
  ('00000000-0000-0000-0000-000000000004', 'Unconfirmed@example.test', null),
  ('00000000-0000-0000-0000-000000000005', 'outsider@example.test', now()),
  ('00000000-0000-0000-0000-000000000006', 'new@example.test', now());

insert into public.members (user_id, email, role)
select id, lower(email), 'owner' from auth.users
where id = '00000000-0000-0000-0000-000000000001' and email_confirmed_at is not null;

insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000002', 'editor@example.test', 'editor'),
  ('00000000-0000-0000-0000-000000000003', 'viewer@example.test', 'viewer');

insert into public.collection_invites (email, role) values
  ('unconfirmed@example.test', 'editor'), ('new@example.test', 'viewer');

insert into public.watches (id, manufacturer, model) values
  ('10000000-0000-0000-0000-000000000001', 'Example', 'One');

insert into public.watch_photos (id, watch_id, path, filename, is_cover) values
  ('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001',
    'one.jpg', 'one.jpg', true),
  ('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000001',
    'two.jpg', 'two.jpg', false);

insert into public.journal_entries (watch_id, author_id, author_email, body) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001',
    'owner@example.test', 'Owner entry');

insert into public.blog_posts (slug, title, body, published_at, image_path, watch_id) values
  ('published', 'Published', 'Public body', now(), 'published.jpg', '10000000-0000-0000-0000-000000000001'),
  ('draft', 'Draft', 'Draft body', null, 'draft.jpg', null),
  ('future', 'Future', 'Future body', now() + interval '1 day', 'future.jpg', null);

insert into storage.objects (bucket_id, name) values
  ('watch-photos', 'one.jpg'), ('blog-photos', 'published.jpg'),
  ('blog-photos', 'draft.jpg'), ('blog-photos', 'future.jpg'),
  ('blog-photos', 'unused.jpg');

select pg_temp.check_permission(
  (select array_agg(id order by id) from storage.buckets
   where not public and id in ('blog-photos', 'watch-photos')) = array['blog-photos', 'watch-photos'],
  'both storage buckets enforce object policies');

set local role anon;
set local storage.operation = 'storage.object.get_authenticated';
select pg_temp.denied('select * from public.watches', 'anonymous inventory reads');
select pg_temp.denied('select * from public.journal_entries', 'anonymous journal reads');
select pg_temp.denied('select watch_id from public.blog_posts', 'anonymous private association reads');
select pg_temp.denied('select public.claim_collection_invite()', 'anonymous invite claims');
select pg_temp.denied($q$select public.set_watch_cover('20000000-0000-0000-0000-000000000002')$q$,
  'anonymous cover changes');
select pg_temp.check_permission(
  (select array_agg(slug) from public.published_blog_posts) = array['published'],
  'anonymous readers see only published posts');
select pg_temp.check_permission(
  (select array_agg(name) from storage.objects where bucket_id in ('watch-photos', 'blog-photos'))
    = array['published.jpg'],
  'anonymous readers see only selected published photos');
set local storage.operation = 'storage.object.sign';
select pg_temp.check_permission(not exists (select from storage.objects where bucket_id = 'blog-photos'),
  'anonymous callers cannot mint links that survive unpublishing');
set local storage.operation = 'storage.object.get_authenticated';

set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-000000000005', 'new@example.test');
select pg_temp.check_permission(public.claim_collection_invite() is null,
  'a JWT email cannot substitute for the authenticated user’s email');
select pg_temp.sign_in('00000000-0000-0000-0000-000000000005', 'outsider@example.test');
select pg_temp.check_permission(public.claim_collection_invite() is null, 'a confirmed outsider needs an invite');
select pg_temp.check_permission(not exists (select from public.watches), 'outsider inventory is private');
select pg_temp.check_permission(not exists (select from public.members), 'outsider membership is private');
select pg_temp.check_permission(not exists (select from public.blog_posts), 'outsider cannot query base blog rows');
select pg_temp.check_permission(exists (select from public.published_blog_posts where slug = 'published'),
  'signed-in outsiders can read public posts');
select pg_temp.denied($q$insert into public.watches (manufacturer, model) values ('Example', 'Outsider')$q$,
  'outsider watch creation');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000004', 'unconfirmed@example.test');
select pg_temp.check_permission(public.claim_collection_invite() is null, 'unconfirmed email cannot claim an invite');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000006', 'NEW@example.test');
select pg_temp.check_permission(public.claim_collection_invite() = 'viewer', 'email matching ignores case');
select pg_temp.check_permission(public.claim_collection_invite() = 'viewer', 'invite claim can be retried');
select pg_temp.check_permission((select email from public.members) = 'new@example.test',
  'claim grants visibility to one’s own membership');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.check_permission((select count(*) from public.watches) = 1, 'viewer can read watches');
select pg_temp.check_permission((select count(*) from public.watch_photos) = 2, 'viewer can read photo metadata');
select pg_temp.check_permission((select count(*) from public.journal_entries) = 1, 'viewer can read the journal');
select pg_temp.check_permission((select count(*) from storage.objects where bucket_id = 'watch-photos') = 1,
  'viewer can read private photos');
select pg_temp.denied($q$insert into public.watches (manufacturer, model) values ('Example', 'Viewer')$q$,
  'viewer watch creation');
select pg_temp.denied($q$insert into storage.objects (bucket_id, name) values ('watch-photos', 'viewer.jpg')$q$,
  'viewer watch photo upload');
select pg_temp.denied($q$insert into public.journal_entries (watch_id, body)
  values ('10000000-0000-0000-0000-000000000001', 'Viewer entry')$q$, 'viewer journal creation');
select pg_temp.denied($q$select public.set_watch_cover('20000000-0000-0000-0000-000000000002')$q$,
  'viewer cover change');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
insert into public.watches (manufacturer, model) values ('Example', 'Editor watch');
update public.watches set model = 'Edited' where id = '10000000-0000-0000-0000-000000000001';
delete from public.watches where id = '10000000-0000-0000-0000-000000000001';
select pg_temp.check_permission(
  (select model from public.watches where id = '10000000-0000-0000-0000-000000000001') = 'Edited',
  'editor can edit a watch and the owner alone can delete it');

insert into public.journal_entries (watch_id, body)
values ('10000000-0000-0000-0000-000000000001', 'Editor entry');
select pg_temp.check_permission(
  (select author_id = '00000000-0000-0000-0000-000000000002' and author_email = 'editor@example.test'
   from public.journal_entries where body = 'Editor entry'), 'journal attribution defaults to the caller');
select pg_temp.denied($q$insert into public.journal_entries (watch_id, author_id, body)
  values ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001', 'Forged')$q$,
  'editor cannot forge a journal author ID');
select pg_temp.denied($q$insert into public.journal_entries (watch_id, author_email, body)
  values ('10000000-0000-0000-0000-000000000001', 'owner@example.test', 'Forged')$q$,
  'editor cannot forge a journal author email');

insert into storage.objects (bucket_id, name) values ('watch-photos', 'editor.jpg');
update storage.objects set name = 'renamed.jpg' where bucket_id = 'watch-photos' and name = 'editor.jpg';
select pg_temp.check_permission(exists (select from storage.objects where bucket_id = 'watch-photos'
  and name = 'renamed.jpg'), 'editor can rename a private photo');
delete from storage.objects where bucket_id = 'watch-photos' and name = 'renamed.jpg';
select pg_temp.check_permission(not exists (select from storage.objects where bucket_id = 'watch-photos'
  and name = 'renamed.jpg'), 'editor can remove a private photo');

select public.set_watch_cover(photo_id => '20000000-0000-0000-0000-000000000002');
select public.set_watch_cover(photo_id => '20000000-0000-0000-0000-000000000002');
select pg_temp.check_permission((select array_agg(path) from public.watch_photos where is_cover) = array['two.jpg'],
  'cover selection replaces the old cover and is retryable');
select pg_temp.denied($q$update public.watch_photos set is_cover = true where path = 'one.jpg'$q$,
  'direct cover updates must use the RPC');
select pg_temp.denied($q$insert into public.blog_posts (slug, title, body) values ('editor', 'Editor', 'Body')$q$,
  'editor cannot create posts');
select pg_temp.denied($q$insert into storage.objects (bucket_id, name) values ('blog-photos', 'editor.jpg')$q$,
  'editor cannot upload blog photos');
select pg_temp.denied($q$insert into public.collection_invites (email, role) values ('test@example.test', 'editor')$q$,
  'editor cannot invite users');
update public.members set role = 'owner' where user_id = '00000000-0000-0000-0000-000000000002';
select pg_temp.check_permission((select role from public.members) = 'editor', 'editor cannot self-promote');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check_permission((select count(*) from public.members) = 4, 'owner can manage the roster');
select pg_temp.check_permission(not exists (select from public.collection_invites where email = 'new@example.test'),
  'a successful claim consumes the invite');
select pg_temp.check_permission(exists (select from public.collection_invites where email = 'unconfirmed@example.test'),
  'a failed claim preserves the invite');
insert into public.collection_invites (email, role) values ('invited@example.test', 'editor');
update public.collection_invites set role = 'viewer' where email = 'invited@example.test';
select pg_temp.check_permission((select role from public.collection_invites where email = 'invited@example.test')
  = 'viewer', 'owner can change pending access');
delete from public.collection_invites where email = 'invited@example.test';
select pg_temp.check_permission(not exists (select from public.collection_invites where email = 'invited@example.test'),
  'owner can revoke pending access');
update public.members set role = 'editor' where user_id = '00000000-0000-0000-0000-000000000003';
delete from public.members where user_id in (
  '00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000006');
select pg_temp.check_permission(exists (select from public.members where role = 'owner'),
  'the app cannot remove its owner');
select pg_temp.check_permission((select count(*) from storage.objects where bucket_id = 'blog-photos') = 4,
  'owner can preview unpublished and unused blog photos');
insert into storage.objects (bucket_id, name) values ('blog-photos', 'owner.jpg');
update public.blog_posts set published_at = now(), image_path = 'owner.jpg' where slug = 'draft';
update public.blog_posts set published_at = null where slug = 'published';
select pg_temp.check_permission((select watch_id from public.blog_posts where slug = 'published') =
  '10000000-0000-0000-0000-000000000001', 'owner can read the private blog association');
select pg_temp.check_permission((select array_agg(slug) from public.published_blog_posts) = array['draft'],
  'the public view excludes drafts even for the owner');
delete from public.watches where id = '10000000-0000-0000-0000-000000000001';
select pg_temp.check_permission(not exists (select from public.watch_photos) and
  not exists (select from public.journal_entries) and
  (select watch_id is null from public.blog_posts where slug = 'published'),
  'owner deletion clears watch metadata, journals, and the private association');

select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.check_permission((select role from public.members) = 'editor', 'owner can change a member’s role');
select pg_temp.sign_in('00000000-0000-0000-0000-000000000006', 'new@example.test');
select pg_temp.check_permission(not exists (select from public.watches),
  'revoked members lose collection access with their existing JWT');

reset role;
set local role anon;
set local storage.operation = 'storage.object.get_authenticated';
select pg_temp.check_permission(
  (select array_agg(name) from storage.objects where bucket_id = 'blog-photos') = array['owner.jpg'],
  'publishing and unpublishing immediately change anonymous photo access');

-- TAP output for supabase test db (pg_prove). An assertion raises on failure.
select '1..1' as tap
union all select 'ok 1 - Watch Inventory database permissions';
rollback;
