-- Each member sees and changes only their own AI credential. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'AI credentials test failed: %', description;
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
insert into public.ai_credentials (user_id, provider, key_ciphertext, key_hint) values
  ('00000000-0000-0000-0000-000000000001', 'anthropic', 'v1:a:b:c', 'aaaa');

set local role authenticated;

-- Member: can't see the owner's row; writes only their own.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
select pg_temp.check((select count(*) = 0 from public.ai_credentials), 'member cannot see the owner key');
insert into public.ai_credentials (provider, key_ciphertext, key_hint) values ('openai', 'v1:d:e:f', 'bbbb');
select pg_temp.check((select user_id = '00000000-0000-0000-0000-000000000002' from public.ai_credentials),
  'insert defaults to the member');
insert into public.ai_credentials (provider, key_ciphertext, key_hint) values ('xai', 'v1:g:h:i', 'cccc')
  on conflict (user_id) do update set provider = excluded.provider, key_ciphertext = excluded.key_ciphertext,
    key_hint = excluded.key_hint, updated_at = now();
select pg_temp.check((select provider = 'xai' and key_hint = 'cccc' from public.ai_credentials), 'upsert replaces the key');
-- Same shape the app sends: updated_at in the insert column list.
insert into public.ai_credentials (provider, key_ciphertext, key_hint, updated_at) values ('openai', 'v1:j:k:l', 'dddd', now())
  on conflict (user_id) do update set provider = excluded.provider, key_ciphertext = excluded.key_ciphertext,
    key_hint = excluded.key_hint, updated_at = excluded.updated_at;
select pg_temp.check((select provider = 'openai' and key_hint = 'dddd' from public.ai_credentials), 'app-shaped upsert works');
update public.ai_credentials set key_hint = 'zzzz' where user_id = '00000000-0000-0000-0000-000000000001';
delete from public.ai_credentials where user_id = '00000000-0000-0000-0000-000000000001';
do $$ begin
  insert into public.ai_credentials (user_id, provider, key_ciphertext, key_hint)
    values ('00000000-0000-0000-0000-000000000001', 'openai', 'v1:x:y:z', 'yyyy');
  raise exception 'AI credentials test failed: member set another user id';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  insert into public.ai_credentials (provider, key_ciphertext, key_hint) values ('gemini', 'v1:x:y:z', 'yyyy')
    on conflict (user_id) do update set provider = excluded.provider;
  raise exception 'AI credentials test failed: unknown provider accepted';
exception when check_violation then null;
end $$;
delete from public.ai_credentials;
select pg_temp.check((select count(*) = 0 from public.ai_credentials), 'member removes their key');

-- Owner: their row survived the member's update and delete.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check((select count(*) = 1 and bool_and(key_hint = 'aaaa') from public.ai_credentials),
  'owner key untouched and owner sees only their own');

select '1..1' as tap
union all select 'ok 1 - AI credentials';
rollback;
