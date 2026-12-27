-- Site search over item titles, text field values, journal bodies and tag names.
-- search_collection runs as the caller, so RLS hides anything in categories they can't see.
create extension if not exists pg_trgm with schema extensions;

create index items_title_fts on public.items using gin (to_tsvector('english', title));
create index items_title_trgm on public.items using gin (title extensions.gin_trgm_ops);
create index item_values_text_fts on public.item_values using gin (to_tsvector('english', coalesce(value_text, '')));
create index item_values_text_trgm on public.item_values using gin (value_text extensions.gin_trgm_ops);
create index journal_body_fts on public.journal_entries using gin (to_tsvector('english', body));
create index journal_body_trgm on public.journal_entries using gin (body extensions.gin_trgm_ops);
create index tags_name_trgm on public.tags using gin (name extensions.gin_trgm_ops);

-- HTML-safe excerpt: everything escaped, matches wrapped in <mark>.
create function watch_inventory_private.search_snippet(doc text, query tsquery, needle text)
returns text language plpgsql immutable set search_path = '' as $$
declare
  clean text := translate(coalesce(doc, ''), chr(2) || chr(3), '');
  h text;
  i int;
  s int;
begin
  h := ts_headline('english', clean, query,
    format('StartSel=%s, StopSel=%s, MaxWords=24, MinWords=10, MaxFragments=2, FragmentDelimiter=" ... "', chr(2), chr(3)));
  if strpos(h, chr(2)) = 0 then
    -- Substring hit (eg: "311.30" inside a longer reference): mark it by position.
    i := strpos(lower(clean), lower(needle));
    if i > 0 then
      s := greatest(1, i - 60);
      h := case when s > 1 then '...' else '' end || substr(clean, s, i - s) || chr(2) || substr(clean, i, length(needle))
        || chr(3) || substr(clean, i + length(needle), 60) || case when i + length(needle) + 60 <= length(clean) then '...' else '' end;
    end if;
  end if;
  h := replace(replace(replace(replace(h, '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;');
  return replace(replace(h, chr(2), '<mark>'), chr(3), '</mark>');
end;
$$;

-- kinds: item (titles and field values), journal, tag. max is capped at 50.
create function public.search_collection(q text, kinds text[] default null, category_id uuid default null, max integer default 20)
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

revoke all on function watch_inventory_private.search_snippet(text, tsquery, text) from public, anon;
grant execute on function watch_inventory_private.search_snippet(text, tsquery, text) to authenticated;
revoke all on function public.search_collection(text, text[], uuid, integer) from public, anon;
grant execute on function public.search_collection(text, text[], uuid, integer) to authenticated;
