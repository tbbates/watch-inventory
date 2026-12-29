-- Each account owns its own collection; categories are shared per person.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Collection test failed: %', description;
  end if;
end;
$$;

create function pg_temp.denied(statement text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected a refusal: %', description;
exception when insufficient_privilege or check_violation or foreign_key_violation then
  null;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated')::text, true);
$$;

-- Ann is the site Owner. Bob has his own collection. Cat is invited later.
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', now()),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-0000000000a1', 'ann@example.test', 'owner'),
  ('00000000-0000-0000-0000-0000000000b1', 'bob@example.test', 'member');

insert into public.categories (id, owner_id, name, position) values
  ('a0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 'Watches', 0),
  ('b0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000b1', 'Watches', 0),
  ('b0000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000b1', 'Pens', 1);
insert into public.category_fields (id, category_id, label, field_type, position) values
  ('f0000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'model', 'text', 0),
  ('f0000000-0000-0000-0000-0000000000b1', 'b0000000-0000-0000-0000-000000000001', 'model', 'text', 0);
insert into public.items (id, category_id, title) values
  ('10000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000001', 'Ann watch'),
  ('10000000-0000-0000-0000-0000000000b1', 'b0000000-0000-0000-0000-000000000001', 'Bob watch'),
  ('10000000-0000-0000-0000-0000000000b2', 'b0000000-0000-0000-0000-000000000002', 'Bob pen');
insert into public.item_values (item_id, field_id, value_text) values
  ('10000000-0000-0000-0000-0000000000a1', 'f0000000-0000-0000-0000-0000000000a1', 'Sub'),
  ('10000000-0000-0000-0000-0000000000b1', 'f0000000-0000-0000-0000-0000000000b1', 'Tank');

set local role authenticated;

-- Isolation.
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000a1', 'ann@example.test');
select pg_temp.check((select array_agg(id::text) from public.categories) = array['a0000000-0000-0000-0000-000000000001'],
  'the site Owner sees only her own categories');
select pg_temp.check((select array_agg(title) from public.items) = array['Ann watch'], 'Ann sees only her items');
update public.items set title = 'Changed' where id = '10000000-0000-0000-0000-0000000000b1';
select pg_temp.denied($q$insert into public.category_fields (category_id, label, field_type, position)
  values ('b0000000-0000-0000-0000-000000000001', 'x', 'text', 9)$q$, 'Ann cannot add fields to Bob''s category');
insert into public.categories (name, position) values ('Rings', 1);
select pg_temp.check((select owner_id from public.categories where name = 'Rings') = '00000000-0000-0000-0000-0000000000a1',
  'a new category belongs to its creator');

select pg_temp.sign_in('00000000-0000-0000-0000-0000000000b1', 'bob@example.test');
select pg_temp.check((select count(*) from public.categories) = 2, 'Bob sees his two categories');
select pg_temp.check((select title from public.items where id = '10000000-0000-0000-0000-0000000000b1') = 'Bob watch',
  'Ann could not edit Bob''s item');
insert into public.categories (name, position) values ('Rings', 2);
select pg_temp.check((select count(*) from public.categories where name = 'Rings') = 1,
  'Bob can reuse a name another owner has, and sees only his own');
update public.categories set name = 'Mine' where id = 'a0000000-0000-0000-0000-000000000001';

-- Sharing an existing account: granted at once.
select pg_temp.check(public.share_categories('Ann@Example.test',
  '[{"category_id": "b0000000-0000-0000-0000-000000000001", "role": "viewer"}]') = 'granted', 'sharing with an account grants');
select pg_temp.denied($q$select public.share_categories('ann@example.test',
  '[{"category_id": "a0000000-0000-0000-0000-000000000001", "role": "editor"}]')$q$, 'Bob cannot share Ann''s category');
select pg_temp.check((select array_agg(email order by email) from public.members)
  = array['ann@example.test', 'bob@example.test'], 'Bob sees the email of someone he shares with');

select pg_temp.sign_in('00000000-0000-0000-0000-0000000000a1', 'ann@example.test');
select pg_temp.check((select name from public.categories where id = 'a0000000-0000-0000-0000-000000000001') = 'Watches',
  'Bob could not rename Ann''s category');
select pg_temp.check((select array_agg(title order by title) from public.items) = array['Ann watch', 'Bob watch'],
  'Ann now sees the shared category, not Bob''s pens');
select pg_temp.check((select array_agg(email order by email) from public.members)
  = array['ann@example.test', 'bob@example.test'], 'Ann sees the email of the owner sharing with her');
update public.items set title = 'Changed' where id = '10000000-0000-0000-0000-0000000000b1';

-- Tags belong to the category owner.
select public.add_item_tags('10000000-0000-0000-0000-0000000000a1', array['Daily']);
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000b1', 'bob@example.test');
select pg_temp.check((select title from public.items where id = '10000000-0000-0000-0000-0000000000b1') = 'Bob watch',
  'a viewer cannot edit a shared item');
select public.add_item_tags('10000000-0000-0000-0000-0000000000b2', array['daily']);
select pg_temp.check((select array_agg(name) from public.tags) = array['daily'], 'Bob has his own daily tag, not Ann''s');
select pg_temp.check((select count(*) from public.tags where owner_id = '00000000-0000-0000-0000-0000000000b1') = 1,
  'the tag belongs to Bob');

-- Bob makes Ann an editor on his pens; her tags there belong to Bob.
select public.share_categories('ann@example.test', '[{"category_id": "b0000000-0000-0000-0000-000000000002", "role": "editor"}]');
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000a1', 'ann@example.test');
select public.add_item_tags('10000000-0000-0000-0000-0000000000b2', array['Gift']);
select pg_temp.check((select owner_id from public.tags where name = 'Gift') = '00000000-0000-0000-0000-0000000000b1',
  'an editor''s new tag belongs to the category owner');
select pg_temp.denied($q$insert into public.item_tags (item_id, tag_id)
  select '10000000-0000-0000-0000-0000000000b2', id from public.tags where name = 'Daily'$q$,
  'Ann''s tag cannot go on Bob''s item');
update public.tags set name = 'Present' where name = 'Gift';
select pg_temp.check(exists (select from public.tags where name = 'Gift'), 'only the tag owner renames it');

-- Invites: two owners invite the same new person.
select public.share_categories('cat@example.test', '[{"category_id": "a0000000-0000-0000-0000-000000000001", "role": "auditor"}]');
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000b1', 'bob@example.test');
select pg_temp.check(public.share_categories('cat@example.test',
  '[{"category_id": "b0000000-0000-0000-0000-000000000002", "role": "editor"}]') = 'invited', 'a new email is invited');
select pg_temp.check((select array_agg(invited_by::text) from public.collection_invites) = array['00000000-0000-0000-0000-0000000000b1'],
  'Bob sees only his own invite');

reset role;
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000000c1', 'cat@example.test', now());
set local role authenticated;
select pg_temp.sign_in('00000000-0000-0000-0000-0000000000c1', 'cat@example.test');
select pg_temp.check(public.claim_collection_invite() = 'member', 'Cat claims her invites');
select pg_temp.check((select array_agg(title order by title) from public.items) = array['Ann watch', 'Bob pen'],
  'Cat gets both owners'' shares');
select pg_temp.check(not exists (select from public.categories where owner_id = '00000000-0000-0000-0000-0000000000c1'),
  'Cat starts with an empty collection of her own');
insert into public.categories (name, position) values ('Watches', 0);
select pg_temp.check(exists (select from public.categories where owner_id = '00000000-0000-0000-0000-0000000000c1'),
  'Cat can start her own collection');

reset role;
select pg_temp.check(not exists (select from public.collection_invites where email = 'cat@example.test'), 'claimed invites are gone');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe collections';
rollback;
