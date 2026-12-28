-- Each member's photo inbox is private to them, the owner included. Rolled back.
begin;
set local storage.allow_delete_query = 'true';

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Inbox test failed: %', description;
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

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', 'member');

set local role authenticated;

-- Member adds a photo to their own inbox.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg');
insert into public.inbox_photos (path, filename, size)
  values ('00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg', 'dial.jpg', 1000);
select pg_temp.check((select user_id = '00000000-0000-0000-0000-000000000002' from public.inbox_photos), 'row defaults to the member');
update public.inbox_photos set thumb_path = '00000000-0000-0000-0000-000000000002/b0000000-0000-0000-0000-0000000000b1.webp';
select pg_temp.check((select thumb_path is not null from public.inbox_photos), 'member sets a thumbnail');
select pg_temp.fails($q$insert into public.inbox_photos (path, filename, size)
  values ('00000000-0000-0000-0000-000000000001/x.jpg', 'x.jpg', 1)$q$, 'row pointing into another folder');
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000001/x.jpg')$q$, 'file in another member''s folder');
select pg_temp.fails($q$insert into public.inbox_photos (user_id, path, filename, size)
  values ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001/x.jpg', 'x.jpg', 1)$q$, 'choosing another user id');
select pg_temp.fails($q$update public.inbox_photos set filename = 'renamed.jpg'$q$, 'renaming is not granted');

-- Owner: sees no one else's inbox and can't remove it.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check(not exists (select from public.inbox_photos), 'owner cannot see a member inbox row');
select pg_temp.check(not exists (select from storage.objects where bucket_id = 'photo-inbox'), 'owner cannot see a member inbox file');
delete from public.inbox_photos;
delete from storage.objects where bucket_id = 'photo-inbox';

-- Member: still there, then removes it.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
select pg_temp.check((select count(*) = 1 from public.inbox_photos), 'owner delete did nothing');
select pg_temp.check((select count(*) = 1 from storage.objects where bucket_id = 'photo-inbox'), 'owner file delete did nothing');
delete from storage.objects where bucket_id = 'photo-inbox';
delete from public.inbox_photos;
select pg_temp.check(not exists (select from public.inbox_photos), 'member removes their photo');

select '1..1' as tap
union all select 'ok 1 - Photo inbox';
rollback;
