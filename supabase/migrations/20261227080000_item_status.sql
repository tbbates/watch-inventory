-- Item status, provenance and a box-and-papers checklist. Sold, gifted and
-- wishlist items are not held: they leave the grid, totals, report and reminders.
alter table public.items
  add column status text not null default 'owned'
    check (status in ('owned', 'in_service', 'loaned', 'sold', 'gifted', 'wishlist')),
  add column acquired_from text check (acquired_from = btrim(acquired_from) and length(acquired_from) between 1 and 160),
  add column departed_to text check (departed_to = btrim(departed_to) and length(departed_to) between 1 and 160),
  add column departed_on date,
  add column included text[] not null default '{}'
    check (included <@ array['box', 'papers', 'links', 'service_cards']);
grant update (status, acquired_from, departed_to, departed_on, included) on public.items to authenticated;

-- Search also covers who an item came from and went to. Body otherwise unchanged.
create or replace function public.search_collection(q text, kinds text[] default null, category_id uuid default null, max integer default 20)
returns table (kind text, item_id uuid, entry_id uuid, tag_id uuid, category_id uuid, category_name text,
  title text, snippet text, rank real)
language sql stable security invoker set search_path = '' as $$
  with input as (
    select btrim(q) as needle,
      websearch_to_tsquery('english', btrim(q)) as query,
      '%' || replace(replace(replace(btrim(q), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pattern
    where length(btrim(q)) between 2 and 200
  ),
  hits as (
    select 'item' as kind, i.id as item_id, null::uuid as entry_id, null::uuid as tag_id, i.title as doc,
      to_tsvector('english', i.title) as vec
    from public.items i, input
    where to_tsvector('english', i.title) @@ input.query or i.title ilike input.pattern
    union all
    select 'item', v.item_id, null, null, f.label || ': ' || v.value_text, to_tsvector('english', coalesce(v.value_text, ''))
    from public.item_values v join public.category_fields f on f.id = v.field_id, input
    where to_tsvector('english', coalesce(v.value_text, '')) @@ input.query or v.value_text ilike input.pattern
    union all
    select 'journal', j.item_id, j.id, null, j.body, to_tsvector('english', j.body)
    from public.journal_entries j, input
    where to_tsvector('english', j.body) @@ input.query or j.body ilike input.pattern
    union all
    select 'item', v.item_id, null, null, 'Value note: ' || v.note, to_tsvector('english', v.note)
    from public.item_valuations v, input
    where v.note is not null and (to_tsvector('english', v.note) @@ input.query or v.note ilike input.pattern)
    union all
    select 'item', s.item_id, null, null, 'Service: ' || coalesce(s.serviced_by || ': ', '') || s.work_done,
      to_tsvector('english', coalesce(s.serviced_by, '') || ' ' || s.work_done)
    from public.service_records s, input
    where to_tsvector('english', coalesce(s.serviced_by, '') || ' ' || s.work_done) @@ input.query
      or s.work_done ilike input.pattern or s.serviced_by ilike input.pattern
    union all
    select 'item', i.id, null, null, p.label || ': ' || p.who, to_tsvector('english', p.who)
    from public.items i
    cross join lateral (values ('Came from', i.acquired_from), ('Went to', i.departed_to)) p (label, who), input
    where p.who is not null and (to_tsvector('english', p.who) @@ input.query or p.who ilike input.pattern)
    union all
    select 'tag', it.item_id, null, t.id, t.name, to_tsvector('english', t.name)
    from public.tags t join public.item_tags it on it.tag_id = t.id, input
    where to_tsvector('english', t.name) @@ input.query or t.name ilike input.pattern
  ),
  ranked as (
    select distinct on (h.kind, h.item_id, h.entry_id, h.tag_id)
      h.kind, h.item_id, h.entry_id, h.tag_id, i.category_id, c.name as category_name, i.title,
      watch_inventory_private.search_snippet(h.doc, input.query, input.needle) as snippet,
      (ts_rank(h.vec, input.query) + extensions.word_similarity(input.needle, h.doc))::real as rank
    from hits h
    join public.items i on i.id = h.item_id
    join public.categories c on c.id = i.category_id
    cross join input
    where (search_collection.kinds is null or h.kind = any (search_collection.kinds))
      and (search_collection.category_id is null or i.category_id = search_collection.category_id)
    order by h.kind, h.item_id, h.entry_id, h.tag_id, rank desc
  )
  select * from ranked
  order by rank desc, title
  limit least(greatest(coalesce(search_collection.max, 20), 1), 50);
$$;

-- Reminders cover held items only. Body otherwise unchanged.
create or replace function public.due_reminders(p_today date default current_date, p_days integer default 30)
returns table (item_id uuid, category_id uuid, title text, category_name text, kind text, due_on date)
language sql stable security invoker set search_path = '' as $$
  select i.id, i.category_id, i.title, c.name, d.kind, d.due_on
  from public.items i
  join public.categories c on c.id = i.category_id
  cross join lateral (values ('service', i.next_service_due), ('warranty', i.warranty_ends)) d (kind, due_on)
  where i.status in ('owned', 'in_service', 'loaned')
    and d.due_on between p_today - p_days and p_today + p_days
    and not exists (select 1 from public.reminder_log r where r.item_id = i.id and r.kind = d.kind and r.due_on = d.due_on)
  order by d.due_on, i.title, d.kind;
$$;

-- Restore fills status and checklist defaults for older backups. Body otherwise unchanged.
CREATE OR REPLACE FUNCTION public.restore_collection(manifest jsonb, apply boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result jsonb;
  removed text[];
  restored int := 0;
  invited int := 0;
  skipped int := 0;
  g record;
begin
  if (select auth.jwt() ->> 'client_id') is not null then
    raise exception 'Not available to connected apps.' using errcode = '42501';
  end if;
  if not watch_inventory_private.is_owner() then
    raise exception 'Only the owner can restore the collection.' using errcode = '42501';
  end if;
  if manifest ->> 'version' is distinct from '2' then
    raise exception 'This backup version is not supported.' using errcode = '22023';
  end if;
  -- Categories with no items (eg: the seeded ones) are replaced; anything else refuses.
  if exists (select 1 from public.items) or exists (select 1 from public.blog_posts)
    or exists (select 1 from public.attachments) or exists (select 1 from public.collection_invites)
    or exists (select 1 from public.member_categories) then
    raise exception 'The collection is not empty.' using errcode = '55000';
  end if;
  select coalesce(array_agg(name order by position, name), '{}') into removed from public.categories;

  begin
    delete from public.categories where true; -- pg_safeupdate refuses a bare delete over the API
    delete from public.tags where true; -- with no items, every tag is unused
    insert into public.categories select * from jsonb_populate_recordset(null::public.categories, manifest -> 'categories');
    insert into public.category_fields select * from jsonb_populate_recordset(null::public.category_fields, manifest -> 'fields');
    -- Older backups have no status or checklist; fill the column defaults under each row.
    insert into public.items select * from jsonb_populate_recordset(null::public.items,
      (select coalesce(jsonb_agg('{"status": "owned", "included": []}'::jsonb || r), '[]')
       from jsonb_array_elements(coalesce(manifest -> 'items', '[]')) r));
    insert into public.tags select * from jsonb_populate_recordset(null::public.tags, manifest -> 'tags');
    insert into public.item_tags select * from jsonb_populate_recordset(null::public.item_tags, manifest -> 'item_tags');
    insert into public.item_values select * from jsonb_populate_recordset(null::public.item_values, manifest -> 'values');
    insert into public.item_photos select * from jsonb_populate_recordset(null::public.item_photos, manifest -> 'photos');
    insert into public.service_records select * from jsonb_populate_recordset(null::public.service_records, manifest -> 'service');
    insert into public.item_valuations select * from jsonb_populate_recordset(null::public.item_valuations, manifest -> 'valuations');
    insert into public.journal_entries select * from jsonb_populate_recordset(null::public.journal_entries, manifest -> 'journal');
    insert into public.journal_sources select * from jsonb_populate_recordset(null::public.journal_sources, manifest -> 'journal_sources');
    insert into public.attachments select * from jsonb_populate_recordset(null::public.attachments, manifest -> 'attachments');
    insert into public.blog_posts select * from jsonb_populate_recordset(null::public.blog_posts, manifest -> 'blog_posts');
    insert into public.collection_invites
      select * from jsonb_populate_recordset(null::public.collection_invites, manifest -> 'collection_invites');
    insert into public.invite_categories
      select * from jsonb_populate_recordset(null::public.invite_categories, manifest -> 'invite_categories');

    -- Grants for accounts that still exist come back as grants; others become invites.
    for g in
      select mc.user_id, mc.category_id, mc.role, lower(coalesce(u.email, m.email)) as email, u.id is not null as known
      from jsonb_populate_recordset(null::public.member_categories, manifest -> 'member_categories') mc
      left join jsonb_populate_recordset(null::public.members, manifest -> 'members') m on m.user_id = mc.user_id
      left join auth.users u on u.id = mc.user_id
    loop
      if g.known then
        insert into public.members (user_id, email, role) values (g.user_id, g.email, 'member')
          on conflict (user_id) do nothing;
        insert into public.member_categories (user_id, category_id, role) values (g.user_id, g.category_id, g.role);
        restored := restored + 1;
      elsif g.email is not null then
        insert into public.collection_invites (email) values (g.email) on conflict do nothing;
        insert into public.invite_categories (email, category_id, role) values (g.email, g.category_id, g.role)
          on conflict do nothing;
        invited := invited + 1;
      else
        skipped := skipped + 1;
      end if;
    end loop;

    result := jsonb_build_object(
      'categories', jsonb_array_length(coalesce(manifest -> 'categories', '[]')),
      'fields', jsonb_array_length(coalesce(manifest -> 'fields', '[]')),
      'items', jsonb_array_length(coalesce(manifest -> 'items', '[]')),
      'tags', jsonb_array_length(coalesce(manifest -> 'tags', '[]')),
      'item_tags', jsonb_array_length(coalesce(manifest -> 'item_tags', '[]')),
      'values', jsonb_array_length(coalesce(manifest -> 'values', '[]')),
      'service', jsonb_array_length(coalesce(manifest -> 'service', '[]')),
      'valuations', jsonb_array_length(coalesce(manifest -> 'valuations', '[]')),
      'photos', jsonb_array_length(coalesce(manifest -> 'photos', '[]')),
      'journal', jsonb_array_length(coalesce(manifest -> 'journal', '[]')),
      'journal_sources', jsonb_array_length(coalesce(manifest -> 'journal_sources', '[]')),
      'attachments', jsonb_array_length(coalesce(manifest -> 'attachments', '[]')),
      'blog_posts', jsonb_array_length(coalesce(manifest -> 'blog_posts', '[]')),
      'invites', jsonb_array_length(coalesce(manifest -> 'collection_invites', '[]')),
      'grants_restored', restored, 'grants_as_invites', invited, 'grants_skipped', skipped,
      'removed_categories', to_jsonb(removed), 'applied', apply);
    if not apply then
      raise exception 'dry run' using errcode = 'ZSDRY';
    end if;
  exception when sqlstate 'ZSDRY' then
    null;
  end;
  return result;
end;
$function$;
