-- Suggestions cache and dismissals follow category access. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Suggestions test failed: %', description;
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
  ('00000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000003', 'Gamma', 12);
insert into public.member_categories (user_id, category_id, role) values
  ('00000000-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000001', 'editor'),
  ('00000000-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-000000000001', 'viewer');
insert into public.category_suggestions (category_id, items_hash, suggestions) values
  ('a0000000-0000-0000-0000-000000000001', repeat('a', 64), '[{"name":"Alpha pick","reason":"r","source_url":"https://a.test"}]'),
  ('c0000000-0000-0000-0000-000000000003', repeat('c', 64), '[{"name":"Gamma pick","reason":"r","source_url":"https://c.test"}]');
insert into public.suggestion_dismissals (category_id, name, dismissed_by) values
  ('c0000000-0000-0000-0000-000000000003', 'Gamma secret', '00000000-0000-0000-0000-000000000001');

set local role authenticated;

-- Viewer on Alpha: reads Alpha only, writes nothing.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000003', 'viewer@example.test');
select pg_temp.check((select count(*) = 1 and bool_and(category_id = 'a0000000-0000-0000-0000-000000000001')
  from public.category_suggestions), 'viewer sees only the Alpha cache');
select pg_temp.check((select count(*) = 0 from public.suggestion_dismissals), 'viewer sees no Gamma dismissals');
select pg_temp.denied($$insert into public.suggestion_dismissals (category_id, name)
  values ('a0000000-0000-0000-0000-000000000001', 'Nope')$$, 'viewer cannot dismiss');
update public.category_suggestions set items_hash = repeat('v', 64) where category_id = 'a0000000-0000-0000-0000-000000000001';
select pg_temp.check((select items_hash = repeat('a', 64) from public.category_suggestions
  where category_id = 'a0000000-0000-0000-0000-000000000001'), 'viewer update changed nothing');
select pg_temp.denied($$select public.claim_suggestion_run('a0000000-0000-0000-0000-000000000001')$$, 'viewer cannot claim a run');
delete from public.category_suggestions where category_id = 'a0000000-0000-0000-0000-000000000001';
select pg_temp.check((select count(*) = 1 from public.category_suggestions where category_id = 'a0000000-0000-0000-0000-000000000001'),
  'viewer delete removed nothing');
select pg_temp.denied($$insert into public.items (category_id, title, status)
  values ('a0000000-0000-0000-0000-000000000001', 'Wish', 'wishlist')$$, 'viewer cannot add a wishlist item');

-- Editor on Alpha: writes Alpha, not Gamma.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
insert into public.suggestion_dismissals (category_id, name) values ('a0000000-0000-0000-0000-000000000001', 'Alpha pick');
select pg_temp.check((select dismissed_by = '00000000-0000-0000-0000-000000000002' from public.suggestion_dismissals
  where name = 'Alpha pick'), 'dismissal records the editor');
do $$ begin
  insert into public.suggestion_dismissals (category_id, name) values ('a0000000-0000-0000-0000-000000000001', 'ALPHA PICK');
  raise exception 'Suggestions test failed: duplicate dismissal ignoring case was accepted';
exception when unique_violation then null;
end $$;
insert into public.category_suggestions (category_id, items_hash, suggestions)
  values ('a0000000-0000-0000-0000-000000000001', repeat('e', 64), '[]')
  on conflict (category_id) do update set items_hash = excluded.items_hash, suggestions = excluded.suggestions, created_at = now();
select pg_temp.check((select items_hash = repeat('e', 64) from public.category_suggestions
  where category_id = 'a0000000-0000-0000-0000-000000000001'), 'editor upserts the Alpha cache');
select pg_temp.denied($$insert into public.suggestion_dismissals (category_id, name)
  values ('c0000000-0000-0000-0000-000000000003', 'Nope')$$, 'editor cannot dismiss in Gamma');
select pg_temp.denied($$insert into public.category_suggestions (category_id, items_hash, suggestions)
  values ('c0000000-0000-0000-0000-000000000003', repeat('x', 64), '[]')
  on conflict (category_id) do update set items_hash = excluded.items_hash$$, 'editor cannot write the Gamma cache');
insert into public.items (category_id, title, status) values ('a0000000-0000-0000-0000-000000000001', 'Wish', 'wishlist');
select pg_temp.check((select count(*) = 1 from public.items where title = 'Wish' and status = 'wishlist'),
  'editor adds a wishlist item');
select pg_temp.check((select public.claim_suggestion_run('a0000000-0000-0000-0000-000000000001') = false),
  'recent run blocks a second claim');
reset role;
update public.category_suggestions set created_at = now() - interval '11 minutes'
  where category_id = 'a0000000-0000-0000-0000-000000000001';
set local role authenticated;
select pg_temp.check((select public.claim_suggestion_run('a0000000-0000-0000-0000-000000000001') = true),
  'old run allows a claim');
select pg_temp.check((select public.claim_suggestion_run('a0000000-0000-0000-0000-000000000001') = false),
  'the claim blocks the next one');
delete from public.category_suggestions where category_id = 'a0000000-0000-0000-0000-000000000001';
select pg_temp.check((select public.claim_suggestion_run('a0000000-0000-0000-0000-000000000001') = true),
  'claim with no row inserts a placeholder');
select pg_temp.check((select suggestions = '[]'::jsonb from public.category_suggestions
  where category_id = 'a0000000-0000-0000-0000-000000000001'), 'placeholder is empty');

-- Owner sees both categories.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check((select count(*) = 2 from public.category_suggestions), 'owner sees both caches');
select pg_temp.check((select count(*) = 2 from public.suggestion_dismissals), 'owner sees both dismissals');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe suggestions';
rollback;
