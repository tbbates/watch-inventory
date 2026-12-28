-- assistant_preferences: each member reads and writes only their own row. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Assistant preferences test failed: %', description;
  end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'email', email,
    'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'one@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'two@example.test', now());

set local role authenticated;

select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'one@example.test');
insert into public.assistant_preferences (assistant) values ('grok');
select pg_temp.check((select assistant from public.assistant_preferences) = 'grok', 'own row readable');
insert into public.assistant_preferences (assistant) values ('chatgpt')
  on conflict (user_id) do update set assistant = excluded.assistant, updated_at = now();
select pg_temp.check((select assistant from public.assistant_preferences) = 'chatgpt', 'upsert updates own row');

do $$ begin
  insert into public.assistant_preferences (assistant) values ('anthropic');
  raise exception 'Assistant preferences test failed: unknown assistant saved';
exception when check_violation then null;
end $$;

select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'two@example.test');
select pg_temp.check((select count(*) from public.assistant_preferences) = 0, 'other member sees nothing');
update public.assistant_preferences set assistant = 'other';
do $$ begin
  insert into public.assistant_preferences (user_id, assistant) values ('00000000-0000-0000-0000-000000000001', 'other');
  raise exception 'Assistant preferences test failed: wrote another member''s row';
exception when insufficient_privilege then null;
end $$;

reset role;
set local role anon;
do $$ begin
  perform 1 from public.assistant_preferences;
  raise exception 'Assistant preferences test failed: anon read';
exception when insufficient_privilege then null;
end $$;

reset role;
select pg_temp.check((select assistant from public.assistant_preferences
  where user_id = '00000000-0000-0000-0000-000000000001') = 'chatgpt', 'other member could not change it');

select '1..1' as tap
union all select 'ok 1 - Assistant preferences';
rollback;
