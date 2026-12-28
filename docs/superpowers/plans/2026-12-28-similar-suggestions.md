# Similar Item Suggestions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Suggest lesser-known makers, artists or models similar to a category's held items, through two new MCP tools and a prompt, and through an in-app panel that calls the Claude API with web search.

**Architecture:** A new `lib/suggest.ts` holds the profile builder, hashing, filtering, reply parsing, the run decision, the DB helpers and the panel route handler. MCP tools and the in-app panel both use it. The Claude call lives in `lib/suggest-claude.ts`, loaded with a dynamic import so unit tests never load the SDK. Two new tables cache suggestions and record dismissals under the same RLS helpers the item tables use.

**Tech Stack:** Next.js 16 route handlers, htmx 2, Supabase (Postgres + RLS), `@modelcontextprotocol/server`, `@anthropic-ai/sdk`, zod 4, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-28-similar-suggestions-design.md`

## Global Constraints

- Never run `git commit`, `git add` or `git push`. Each task ends by proposing a commit message in a fenced block. The user commits.
- Model `claude-opus-5-5`. Web search tool `web_search_20260318`, `max_uses: 5`.
- Server-side refusal fallback on: beta `server-side-fallback-2026-07-01`, `fallbacks: 'default'`.
- Button shows only with 3 or more held items (`owned`, `in_service`, `loaned`), edit access and `ANTHROPIC_API_KEY` set.
- One run per category per 10 minutes.
- Only `text` and `select` field values leave the app. Money, number, date and boolean fields are never sent to Anthropic.
- The catch-all route already exports `maxDuration = 120` (`app/[[...path]]/route.ts:24`), so it needs no change. The whole Claude call gets a 100 second deadline.
- No new CSS. Reuse existing classes (`button`, `secondary`, `page-heading`, `inline-actions`, `notice`).
- Comments short, English, no AI fingerprints.

**Changes from the spec (for the user to confirm):**
1. The reply comes back as JSON in plain text, validated with zod, instead of `output_config.format`. Web search answers carry citations, and the skill docs say citations don't work alongside `output_config.format`. Plain-text JSON works either way.
2. There is no "force" flag on Refresh. Dismissed names go into `items_hash`, so dismissing a suggestion or adding one to the wishlist changes the hash and lets Refresh run again. With the force flag, Refresh would skip the hash check every time and the hash would never be used.
3. Only `text` and `select` field values go into the profile, so prices and dates never leave the app.

---

## File Structure

- Create `supabase/migrations/20261228020000_suggestions.sql`: two tables, grants, RLS.
- Create `supabase/tests/suggestions.test.sql`: RLS checks for both tables and wishlist inserts.
- Create `lib/suggest.ts`: types, pure helpers, DB helpers, panel loader, POST handler.
- Create `lib/suggest-claude.ts`: `fetchSuggestions(profile)`, the only file that imports the SDK.
- Create `test/suggest.test.ts`: unit tests for the pure helpers and the panel view.
- Modify `lib/mcp/tools.ts`: two schemas, two tools, two definitions, the prompt, the instructions line.
- Modify `test/mcp.test.ts`: schema and prompt text tests.
- Modify `lib/views.ts`: `suggestionsPanel` view, privacy page line.
- Modify `lib/collection.ts`: append the panel in `categoryList`.
- Modify `app/[[...path]]/route.ts`: POST route for `/c/<id>/suggestions[/wishlist|/dismiss]`.
- Modify `package.json` / `package-lock.json`: `@anthropic-ai/sdk`.

---

### Task 1: Tables and RLS

**Files:**
- Create: `supabase/migrations/20261228020000_suggestions.sql`
- Test: `supabase/tests/suggestions.test.sql`

**Interfaces:**
- Produces: tables `public.category_suggestions (category_id, items_hash, suggestions, created_at)` and `public.suggestion_dismissals (id, category_id, name, dismissed_by, created_at)`. Later tasks read and write them through supabase-js.

- [ ] **Step 0: Branch**

Run: `git checkout -b feat/similar-suggestions`

- [ ] **Step 1: Write the failing test**

Create `supabase/tests/suggestions.test.sql`:

```sql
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
insert into public.categories (id, name, position) values
  ('a0000000-0000-0000-0000-000000000001', 'Alpha', 10),
  ('c0000000-0000-0000-0000-000000000003', 'Gamma', 12);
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
select pg_temp.denied($$insert into public.items (category_id, title, status)
  values ('a0000000-0000-0000-0000-000000000001', 'Wish', 'wishlist')$$, 'viewer cannot add a wishlist item');

-- Editor on Alpha: writes Alpha, not Gamma.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'editor@example.test');
select pg_temp.check((select items_hash = repeat('a', 64) from public.category_suggestions
  where category_id = 'a0000000-0000-0000-0000-000000000001'), 'viewer update changed nothing');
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

-- Owner sees both categories.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check((select count(*) = 2 from public.category_suggestions), 'owner sees both caches');
select pg_temp.check((select count(*) = 2 from public.suggestion_dismissals), 'owner sees both dismissals');

select '1..1' as tap
union all select 'ok 1 - Zeit Safe suggestions';
rollback;
```

- [ ] **Step 2: Run test to verify it fails**

Run: `supabase test db`
Expected: `suggestions.test.sql` fails with `relation "public.category_suggestions" does not exist`. The other 5 suites pass.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261228020000_suggestions.sql`:

```sql
-- Cached Claude suggestions per category, and names a member chose to hide.
create table public.category_suggestions (
  category_id uuid primary key references public.categories (id) on delete cascade,
  items_hash text not null check (length(items_hash) = 64),
  suggestions jsonb not null check (jsonb_typeof(suggestions) = 'array'),
  created_at timestamptz not null default now()
);

create table public.suggestion_dismissals (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references public.categories (id) on delete cascade,
  name text not null check (name = btrim(name) and length(name) between 1 and 200),
  dismissed_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
create unique index suggestion_dismissals_name_key on public.suggestion_dismissals (category_id, lower(name));

revoke all on public.category_suggestions, public.suggestion_dismissals from public, anon, authenticated;
grant select, insert, update (items_hash, suggestions, created_at) on public.category_suggestions to authenticated;
grant select, insert (category_id, name) on public.suggestion_dismissals to authenticated;

alter table public.category_suggestions enable row level security;
alter table public.suggestion_dismissals enable row level security;

create policy category_suggestions_view on public.category_suggestions for select to authenticated
  using ((select watch_inventory_private.can_view(category_id)));
create policy category_suggestions_create on public.category_suggestions for insert to authenticated
  with check ((select watch_inventory_private.can_edit(category_id)));
create policy category_suggestions_update on public.category_suggestions for update to authenticated
  using ((select watch_inventory_private.can_edit(category_id)))
  with check ((select watch_inventory_private.can_edit(category_id)));

create policy suggestion_dismissals_view on public.suggestion_dismissals for select to authenticated
  using ((select watch_inventory_private.can_view(category_id)));
create policy suggestion_dismissals_create on public.suggestion_dismissals for insert to authenticated
  with check ((select watch_inventory_private.can_edit(category_id)) and dismissed_by = (select auth.uid()));
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `supabase db reset && supabase test db`
Expected: 6 of 6 suites pass.

If the Gamma cache denial fails because the upsert's insert is refused with a different SQLSTATE, read the error. RLS insert refusals are `42501` (`insufficient_privilege`), so this should pass as written.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(Suggest): add suggestion cache and dismissals

Two tables behind the existing category RLS helpers. Viewers read,
editors and the owner write. Dismissals are unique per category
ignoring case.
```

---

### Task 2: Pure helpers in `lib/suggest.ts`

**Files:**
- Create: `lib/suggest.ts`
- Test: `test/suggest.test.ts`

**Interfaces:**
- Consumes: `heldStatuses`, `displayFieldValue`, types `CategoryField`, `Item`, `ItemValue` from `lib/model.ts`.
- Produces (exported from `lib/suggest.ts`):
  - `type ProfileItem = { title: string; details: Record<string, string>; tags: string[] }`
  - `type Profile = { category: string; held: ProfileItem[]; wishlist: string[]; dismissed: string[] }`
  - `type Suggestion = { name: string; reason: string; source_url: string }`
  - `type CachedSuggestions = { items_hash: string; suggestions: Suggestion[]; created_at: string }`
  - `const MIN_HELD = 3`, `const RERUN_MS = 600000`
  - `buildProfile(category: string, fields: CategoryField[], items: Item[], values: ItemValue[], tags: Map<string, string[]>, dismissed: string[]): Profile`
  - `itemsHash(items: Pick<Item, 'id' | 'status'>[], dismissed: string[]): string` (64 hex chars)
  - `filterSuggestions(list: Suggestion[], profile: Profile): Suggestion[]`
  - `parseSuggestions(text: string): Suggestion[] | null`
  - `decideRun(cached: Pick<CachedSuggestions, 'items_hash' | 'created_at'> | null, hash: string, now?: number): 'run' | 'cached' | 'wait'`
  - `suggestionPrompt(profile: Profile): string`

- [ ] **Step 1: Write the failing tests**

Create `test/suggest.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

const field = (id: string, label: string, field_type: string) =>
  ({ id, category_id: 'c', label, field_type, options: null, position: 0, required: false }) as never;
const item = (id: string, title: string, status: string) => ({ id, category_id: 'c', title, created_at: '', status }) as never;
const profile = { category: 'Paintings', held: [{ title: 'Water Lilies', details: {}, tags: [] }], wishlist: ['Haystacks'], dismissed: ['Old Pick'] };
const pick = (name: string, source_url = 'https://example.test/a') => ({ name, reason: 'Similar light.', source_url });

test('buildProfile keeps held text and select values, wishlist titles and dismissals', async () => {
  const { buildProfile } = await import('../lib/suggest.ts');
  const fields = [field('f1', 'Artist', 'text'), field('f2', 'Style', 'select'), field('f3', 'Price', 'money'), field('f4', 'Bought', 'date')];
  const items = [item('i1', 'Water Lilies', 'owned'), item('i2', 'Sold One', 'sold'), item('i3', 'Haystacks', 'wishlist'), item('i4', 'Loaned', 'loaned')];
  const values = [
    { item_id: 'i1', field_id: 'f1', value_text: 'Monet' }, { item_id: 'i1', field_id: 'f2', value_text: 'Impressionism' },
    { item_id: 'i1', field_id: 'f3', value_number: '5000', value_currency: 'USD' }, { item_id: 'i1', field_id: 'f4', value_date: '2020-01-01' },
  ] as never[];
  const result = buildProfile('Paintings', fields, items, values, new Map([['i1', ['garden']]]), ['Old Pick']);
  assert.deepEqual(result, {
    category: 'Paintings',
    held: [{ title: 'Water Lilies', details: { Artist: 'Monet', Style: 'Impressionism' }, tags: ['garden'] },
      { title: 'Loaned', details: {}, tags: [] }],
    wishlist: ['Haystacks'],
    dismissed: ['Old Pick'],
  });
});

test('itemsHash ignores order and changes with held, wishlist and dismissals', async () => {
  const { itemsHash } = await import('../lib/suggest.ts');
  const a = [item('i1', 'A', 'owned'), item('i2', 'B', 'wishlist')];
  const base = itemsHash(a, ['X']);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(itemsHash([...a].reverse(), [' x ']), base);
  assert.notEqual(itemsHash([...a, item('i3', 'C', 'owned')], ['X']), base);
  assert.notEqual(itemsHash([item('i1', 'A', 'owned'), item('i2', 'B', 'owned')], ['X']), base);
  assert.notEqual(itemsHash(a, ['X', 'Y']), base);
  assert.equal(itemsHash([...a, item('i9', 'Gone', 'sold')], ['X']), base);
});

test('filterSuggestions drops held, wishlisted, dismissed, duplicates and bad links', async () => {
  const { filterSuggestions } = await import('../lib/suggest.ts');
  const list = [pick('Gustave Loiseau'), pick(' water lilies '), pick('HAYSTACKS'), pick('old pick'),
    pick('gustave  loiseau'), pick('No Link', 'javascript:alert(1)'), pick('Blank', ''), pick('Henri Le Sidaner')];
  assert.deepEqual(filterSuggestions(list, profile).map((s) => s.name), ['Gustave Loiseau', 'Henri Le Sidaner']);
});

test('parseSuggestions reads the JSON object and rejects anything else', async () => {
  const { parseSuggestions } = await import('../lib/suggest.ts');
  const reply = 'Here you go:\n{"suggestions":[{"name":" Loiseau ","reason":"Light.","source_url":"https://x.test"}]}\nEnjoy.';
  assert.deepEqual(parseSuggestions(reply), [{ name: 'Loiseau', reason: 'Light.', source_url: 'https://x.test' }]);
  assert.equal(parseSuggestions('no json here'), null);
  assert.equal(parseSuggestions('{"suggestions": "nope"}'), null);
  assert.equal(parseSuggestions('{"suggestions":[{"name":"","reason":"r","source_url":"https://x.test"}]}'), null);
  assert.equal(parseSuggestions('{broken'), null);
});

test('decideRun: no cache runs, recent run waits, same hash reuses, new hash runs', async () => {
  const { decideRun, RERUN_MS } = await import('../lib/suggest.ts');
  const now = Date.parse('2026-12-28T12:00:00Z');
  const recent = new Date(now - RERUN_MS + 1000).toISOString();
  const old = new Date(now - RERUN_MS - 1000).toISOString();
  assert.equal(decideRun(null, 'h', now), 'run');
  assert.equal(decideRun({ items_hash: 'other', created_at: recent }, 'h', now), 'wait');
  assert.equal(decideRun({ items_hash: 'h', created_at: old }, 'h', now), 'cached');
  assert.equal(decideRun({ items_hash: 'other', created_at: old }, 'h', now), 'run');
});

test('suggestionPrompt carries the profile and the reply shape', async () => {
  const { suggestionPrompt } = await import('../lib/suggest.ts');
  const text = suggestionPrompt(profile);
  assert.ok(text.includes('"Water Lilies"'));
  assert.ok(text.includes('"Old Pick"'));
  assert.ok(text.includes('{"suggestions":['));
  assert.ok(text.includes('web search'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 6 new tests fail with `Cannot find module '.../lib/suggest.ts'`. Existing tests pass.

- [ ] **Step 3: Write the helpers**

Create `lib/suggest.ts`:

```ts
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { displayFieldValue, heldStatuses } from './model.ts';
import type { CategoryField, Item, ItemValue } from './model.ts';

export type ProfileItem = { title: string; details: Record<string, string>; tags: string[] };
export type Profile = { category: string; held: ProfileItem[]; wishlist: string[]; dismissed: string[] };
export type Suggestion = { name: string; reason: string; source_url: string };
export type CachedSuggestions = { items_hash: string; suggestions: Suggestion[]; created_at: string };

export const MIN_HELD = 3;
export const RERUN_MS = 10 * 60 * 1000;

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const isHeld = (i: Pick<Item, 'status'>) => heldStatuses.includes(i.status ?? 'owned');

// Only text and select values leave the app; prices and dates stay here.
export function buildProfile(category: string, fields: CategoryField[], items: Item[], values: ItemValue[],
  tags: Map<string, string[]>, dismissed: string[]): Profile {
  const shared = fields.filter((f) => f.field_type === 'text' || f.field_type === 'select');
  const byItem = new Map<string, Map<string, ItemValue>>();
  for (const v of values) {
    if (!byItem.has(v.item_id!)) byItem.set(v.item_id!, new Map());
    byItem.get(v.item_id!)!.set(v.field_id, v);
  }
  const held = items.filter(isHeld).map((i) => ({
    title: i.title,
    details: Object.fromEntries(shared.map((f) => [f.label, displayFieldValue(f, byItem.get(i.id)?.get(f.id))]).filter(([, v]) => v !== '')),
    tags: tags.get(i.id) ?? [],
  }));
  return { category, held, wishlist: items.filter((i) => i.status === 'wishlist').map((i) => i.title), dismissed };
}

export function itemsHash(items: Pick<Item, 'id' | 'status'>[], dismissed: string[]) {
  const keys = items.flatMap((i) => (i.status === 'wishlist' ? [`w:${i.id}`] : isHeld(i) ? [`h:${i.id}`] : [])).sort();
  const names = dismissed.map((n) => `d:${norm(n)}`).sort();
  return createHash('sha256').update([...keys, ...names].join('\n')).digest('hex');
}

export function filterSuggestions(list: Suggestion[], profile: Profile) {
  const taken = new Set([...profile.held.map((h) => h.title), ...profile.wishlist, ...profile.dismissed].map(norm));
  const seen = new Set<string>();
  return list.filter((s) => {
    const key = norm(s.name);
    if (!key || taken.has(key) || seen.has(key) || !/^https?:\/\/\S+$/i.test(s.source_url)) return false;
    seen.add(key);
    return true;
  });
}

const reply = z.object({
  suggestions: z.array(z.object({
    name: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(1).max(500),
    source_url: z.string().trim().max(2000),
  })).max(10),
});

// The reply is JSON in plain text; take the outermost object and validate it.
export function parseSuggestions(text: string): Suggestion[] | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = reply.safeParse(JSON.parse(text.slice(start, end + 1)));
    return parsed.success ? parsed.data.suggestions : null;
  } catch {
    return null;
  }
}

export function decideRun(cached: Pick<CachedSuggestions, 'items_hash' | 'created_at'> | null, hash: string, now = Date.now()) {
  if (!cached) return 'run';
  if (now - Date.parse(cached.created_at) < RERUN_MS) return 'wait';
  return cached.items_hash === hash ? 'cached' : 'run';
}

export function suggestionPrompt(profile: Profile) {
  return `Here is the "${profile.category}" category of a private collection, as JSON:\n\n${JSON.stringify(profile, null, 2)}\n\n`
    + 'Suggest up to 5 makers, artists or models the collector may not know, similar in style, era, technique or maker to the held items. '
    + 'Prefer lesser-known names over famous ones. Skip anything named in held, wishlist or dismissed. '
    + 'Use web search to confirm each one exists, and give a page about it as source_url. '
    + 'Reply with only this JSON and nothing else: '
    + '{"suggestions":[{"name":"...","reason":"one sentence on why it fits this collection","source_url":"https://..."}]}';
}
```

`decideRun` returns a string union inferred as `'run' | 'cached' | 'wait'`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test && npm run check`
Expected: all tests pass (71 existing + 6 new). `tsc` reports no errors.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(Suggest): add profile, hash and reply helpers

Pure helpers shared by the MCP tools and the in-app panel. Only text
and select field values go into the profile.
```

---

### Task 3: DB helpers and MCP tools

**Files:**
- Modify: `lib/suggest.ts` (append DB helpers)
- Modify: `lib/mcp/tools.ts`
- Test: `test/mcp.test.ts`

**Interfaces:**
- Consumes: `buildProfile`, `itemsHash`, `Profile`, `CachedSuggestions` (Task 2); `ensure`, `HttpError`, `Database` from `lib/http.ts`; `tagsForItems` from `lib/tags.ts`; `canView`, `canEdit` from `lib/model.ts`.
- Produces (exported from `lib/suggest.ts`):
  - `loadProfile(db: Database, categoryId: string): Promise<{ profile: Profile; hash: string }>`
  - `cachedSuggestions(db: Database, categoryId: string): Promise<CachedSuggestions | null>`
  - `addWishlistItem(db: Database, categoryId: string, title: string, note?: string): Promise<string>` (new item id)
  - `dismissSuggestion(db: Database, categoryId: string, name: string): Promise<void>`
- Produces (exported from `lib/mcp/tools.ts`): `schemas.profile`, `schemas.wishlist`, `suggestPromptText(category: string): string`, MCP tools `collection_profile` and `add_wishlist_item`, MCP prompt `suggest_similar`.

The DB helpers have no unit tests: the suite has no Supabase fake, and they are thin queries. Task 1's pgTAP suite covers their RLS, and Task 6's manual run covers the queries themselves.

- [ ] **Step 1: Write the failing tests**

Append to `test/mcp.test.ts`:

```ts
test('suggestion schemas: uuid category, title and note limits', async () => {
  const { schemas } = await import('../lib/mcp/tools.ts');
  const category_id = '10000000-0000-0000-0000-0000000000a1';
  assert.equal(schemas.profile.safeParse({ category_id }).success, true);
  assert.equal(schemas.profile.safeParse({ category_id: 'nope' }).success, false);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: 'Gustave Loiseau' }).success, true);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: '  ' }).success, false);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: 'x'.repeat(161) }).success, false);
  assert.equal(schemas.wishlist.safeParse({ category_id, title: 'x', note: 'y'.repeat(12001) }).success, false);
});

test('suggest_similar prompt names the category and both tools', async () => {
  const { suggestPromptText, toolNames } = await import('../lib/mcp/tools.ts');
  const text = suggestPromptText('Paintings');
  assert.ok(text.includes('"Paintings"'));
  assert.ok(text.includes('collection_profile') && text.includes('add_wishlist_item'));
  assert.ok(toolNames.includes('collection_profile') && toolNames.includes('add_wishlist_item'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 2 new tests fail (`schemas.profile` is undefined, `suggestPromptText is not a function`).

- [ ] **Step 3: Append DB helpers to `lib/suggest.ts`**

Change the imports at the top of `lib/suggest.ts` to:

```ts
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ensure, HttpError } from './http.ts';
import type { Database } from './http.ts';
import { displayFieldValue, heldStatuses } from './model.ts';
import type { CategoryField, Item, ItemValue } from './model.ts';
import { tagsForItems } from './tags.ts';
```

Append:

```ts
// ponytail: first 200 held and wishlist items only; page through them if a category outgrows that.
export async function loadProfile(db: Database, categoryId: string) {
  const [category, fields, items, dismissals] = await Promise.all([
    db.from('categories').select('name').eq('id', categoryId).maybeSingle(),
    db.from('category_fields').select('*').eq('category_id', categoryId).order('position'),
    db.from('items').select('id, title, status').eq('category_id', categoryId)
      .in('status', [...heldStatuses, 'wishlist']).order('created_at').limit(200),
    db.from('suggestion_dismissals').select('name').eq('category_id', categoryId).order('created_at'),
  ]);
  const cat = ensure(category) as { name: string } | null;
  if (!cat) throw new HttpError(404, 'This category could not be found.');
  const rows = (ensure(items) ?? []) as Item[];
  const ids = rows.map((r) => r.id);
  const values = ids.length ? (ensure(await db.from('item_values').select('*').in('item_id', ids)) ?? []) as ItemValue[] : [];
  const tags = new Map([...await tagsForItems(db, ids)].map(([id, list]) => [id, list.map((t) => t.name)]));
  const dismissed = ((ensure(dismissals) ?? []) as { name: string }[]).map((d) => d.name);
  return { profile: buildProfile(cat.name, (ensure(fields) ?? []) as CategoryField[], rows, values, tags, dismissed), hash: itemsHash(rows, dismissed) };
}

export async function cachedSuggestions(db: Database, categoryId: string) {
  return ensure(await db.from('category_suggestions').select('items_hash, suggestions, created_at')
    .eq('category_id', categoryId).maybeSingle()) as CachedSuggestions | null;
}

export async function addWishlistItem(db: Database, categoryId: string, title: string, note?: string) {
  const item = ensure(await db.from('items').insert({ category_id: categoryId, title, status: 'wishlist' }).select('id').single()) as { id: string };
  if (note) ensure(await db.from('journal_entries').insert({ item_id: item.id, body: note }));
  return item.id;
}

// Dismissing the same name twice is fine.
export async function dismissSuggestion(db: Database, categoryId: string, name: string) {
  const { error } = await db.from('suggestion_dismissals').insert({ category_id: categoryId, name });
  if (error && error.code !== '23505') ensure({ data: null, error });
}
```

- [ ] **Step 4: Add the MCP schemas, tools, definitions and prompt**

In `lib/mcp/tools.ts`:

Change the model import to:

```ts
import { canEdit, canView, displayFieldValue } from '../model.ts';
```

Add after the `import type { McpAuth } from './auth.ts';` line:

```ts
import { addWishlistItem, loadProfile } from '../suggest.ts';
```

Add inside `export const schemas = { ... }`, after `link`:

```ts
  profile: z.object({ category_id: uuid }),
  wishlist: z.object({
    category_id: uuid,
    title: text(160).describe('Name of the maker, artist or model'),
    note: text(MAX_ENTRY).optional().describe('Why it was suggested and a source link. Becomes the first journal entry.'),
  }),
```

Add after the `entryLink` export:

```ts
export const suggestPromptText = (category: string) => `Look at my "${category}" category in Zeit Safe. `
  + 'Find its id with list_categories, then call collection_profile. Suggest about 5 lesser-known makers, artists or models '
  + 'similar in style, era or maker to what I hold, skipping anything I hold, have on my wishlist or dismissed. '
  + 'Give a one-line reason and a source link for each. Then ask which ones to save, and add those with add_wishlist_item, '
  + 'putting the reason and link in note.';
```

Add inside `const tools = { ... }`, after `add_journal_link`:

```ts
  async collection_profile(ctx: Ctx, { category_id }: z.infer<typeof schemas.profile>) {
    if (!canView(ctx.member, category_id)) throw new ToolError('No category with that id is visible to you.');
    return (await loadProfile(ctx.db, category_id)).profile;
  },

  async add_wishlist_item(ctx: Ctx, { category_id, title, note }: z.infer<typeof schemas.wishlist>) {
    if (!canEdit(ctx.member, category_id)) throw new ToolError(`You don't have edit access for this category.`);
    const id = await addWishlistItem(ctx.db, category_id, title.trim(), note);
    return { item_id: id, status: 'wishlist', link: itemLink(ctx.origin, category_id, id) };
  },
```

Add to the end of the `definitions` array:

```ts
  { name: 'collection_profile', title: 'Profile a category', input: schemas.profile, annotations: read,
    description: 'One category in a single call: held items (owned, in service, loaned) with their text and choice field values '
      + 'and tags, wishlist titles, and names the collector dismissed as suggestions. Use before suggesting similar items.' },
  { name: 'add_wishlist_item', title: 'Add to the wishlist', input: schemas.wishlist, annotations: write(false),
    description: 'Create a wishlist item in a category. Put why it was suggested and a source link in note; it becomes the '
      + 'first journal entry. Show the suggestions and get a go-ahead before adding.' },
```

At the end of `registerZeitSafeTools`, after the `for` loop:

```ts
  server.registerPrompt('suggest_similar', {
    title: 'Suggest similar items',
    description: 'Lesser-known makers, artists or models similar to what a category already holds.',
    argsSchema: z.object({ category: z.string().max(100).describe('Category name, eg: Watches') }),
  }, ({ category }: { category: string }) => ({
    messages: [{ role: 'user' as const, content: { type: 'text' as const, text: suggestPromptText(category) } }],
  }));
```

Append to the `instructions` string, before the final `;`:

```ts
  + ' To suggest similar items, use collection_profile, then add_wishlist_item for the ones the owner picks.'
```

- [ ] **Step 5: Run tests and type check**

Run: `npm test && npm run check`
Expected: all tests pass. `tsc` reports no errors. If `registerPrompt`'s callback type rejects the explicit `{ category: string }` annotation, drop the annotation and let it infer from `argsSchema`.

- [ ] **Step 6: Propose commit message (do not commit)**

```
feat(MCP): add collection profile and wishlist tools

collection_profile returns a category in one call. add_wishlist_item
saves a suggestion with its reason as the first journal entry. The
suggest_similar prompt ties them together.
```

---

### Task 4: Claude call

**Files:**
- Create: `lib/suggest-claude.ts`
- Modify: `package.json`, `package-lock.json`

**Interfaces:**
- Consumes: `Profile`, `Suggestion`, `suggestionPrompt`, `parseSuggestions` from `lib/suggest.ts`.
- Produces: `fetchSuggestions(profile: Profile): Promise<Suggestion[]>`. Throws on refusal, an unreadable reply, a timeout or an API error. The caller catches.

Not unit tested: it is a thin wrapper over an external paid API with output that varies. Its pure parts (prompt and parsing) are tested in Task 2. Task 6 covers it with one live run.

- [ ] **Step 1: Install the SDK**

Run: `npm install @anthropic-ai/sdk`
Expected: `package.json` gains `"@anthropic-ai/sdk"` under `dependencies`.

- [ ] **Step 2: Write `lib/suggest-claude.ts`**

```ts
import Anthropic from '@anthropic-ai/sdk';
import { parseSuggestions, suggestionPrompt } from './suggest.ts';
import type { Profile, Suggestion } from './suggest.ts';

// Under the route's 120 second maxDuration.
const DEADLINE_MS = 100_000;

export async function fetchSuggestions(profile: Profile): Promise<Suggestion[]> {
  const client = new Anthropic({ maxRetries: 0 });
  const deadline = Date.now() + DEADLINE_MS;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: suggestionPrompt(profile) }];
  // pause_turn means the server-side search loop stopped early; resend to resume.
  for (let turn = 0; turn < 3; turn++) {
    const response = await client.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 5 }],
      messages,
    }, { timeout: Math.max(1000, deadline - Date.now()) });
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    if (response.stop_reason === 'refusal') throw new Error('Suggestions request was declined');
    const text = response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    const parsed = parseSuggestions(text);
    if (!parsed) throw new Error('Suggestions reply was unreadable');
    return parsed;
  }
  throw new Error('Suggestions search did not finish');
}
```

- [ ] **Step 3: Type check**

Run: `npm run check`
Expected: no errors. If `tsc` rejects `fallbacks`, `web_search_20260318` or `output_config.effort`, the installed SDK is older than those features. Run `npm install @anthropic-ai/sdk@latest` and check again. Do not cast around the error.

- [ ] **Step 4: Propose commit message (do not commit)**

```
feat(Suggest): call Claude with web search

fetchSuggestions sends the category profile to claude-opus-5-5 with
web search and parses the JSON reply. Refusals fall back server-side.
```

---

### Task 5: In-app panel, route and privacy line

**Files:**
- Modify: `lib/views.ts` (new `suggestionsPanel`, privacy page)
- Modify: `lib/suggest.ts` (panel loader and POST handler)
- Modify: `lib/collection.ts:133-155` (`categoryList`)
- Modify: `app/[[...path]]/route.ts` (POST route)
- Test: `test/suggest.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 2 to 4. `notice`, `escape as e` in `lib/views.ts`. `html`, `redirect`, `HttpError` from `lib/http.ts`. `canEdit`, `InputError`, `value` from `lib/model.ts`.
- Produces:
  - `lib/views.ts`: `type SuggestionsView = { categoryId: string; editable: boolean; enabled: boolean; suggestions: Suggestion[] | null; note: string }` and `suggestionsPanel(v: SuggestionsView): string`. Returns `''` when there is nothing to show.
  - `lib/suggest.ts`: `suggestionsPanelFor(db: Database, member: Member, categoryId: string, note?: string): Promise<string>` and `suggestionsPost(db: Database, member: Member, categoryId: string, action: string, form: FormData, request: Request): Promise<Response>`.
  - Routes: `POST /c/<id>/suggestions` (run), `POST /c/<id>/suggestions/wishlist` (form: `name`, `reason`, `source_url`), `POST /c/<id>/suggestions/dismiss` (form: `name`).

- [ ] **Step 1: Write the failing view tests**

Append to `test/suggest.test.ts`:

```ts
test('suggestionsPanel hides for viewers without a cache and offers the button to editors', async () => {
  const { suggestionsPanel } = await import('../lib/views.ts');
  const base = { categoryId: 'c1', editable: false, enabled: true, suggestions: null, note: '' };
  assert.equal(suggestionsPanel(base), '');
  assert.equal(suggestionsPanel({ ...base, editable: true, enabled: false }), '');
  const editor = suggestionsPanel({ ...base, editable: true });
  assert.ok(editor.includes('id="suggestions"'));
  assert.ok(editor.includes('data-hx-post="/c/c1/suggestions"'));
  assert.ok(editor.includes('Suggest similar'));
});

test('suggestionsPanel escapes suggestions and shows actions only to editors', async () => {
  const { suggestionsPanel } = await import('../lib/views.ts');
  const evil = { name: '<script>x</script>', reason: 'A "quote"', source_url: 'https://x.test/?a=1&b=2' };
  const viewer = suggestionsPanel({ categoryId: 'c1', editable: false, enabled: true, suggestions: [evil], note: '' });
  assert.ok(viewer.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(!viewer.includes('<script>'));
  assert.ok(viewer.includes('href="https://x.test/?a=1&amp;b=2"'));
  assert.ok(!viewer.includes('/suggestions/wishlist'));
  const editor = suggestionsPanel({ categoryId: 'c1', editable: true, enabled: true, suggestions: [evil], note: 'Added it.' });
  assert.ok(editor.includes('/c/c1/suggestions/wishlist') && editor.includes('/c/c1/suggestions/dismiss'));
  assert.ok(editor.includes('Refresh suggestions'));
  assert.ok(editor.includes('Added it.'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 2 new tests fail with `suggestionsPanel is not a function`.

- [ ] **Step 3: Add the view**

In `lib/views.ts`, add after the existing `import type { ... } from './model.ts';` line:

```ts
import type { Suggestion } from './suggest.ts';
```

Add after the `itemList` function:

```ts
export type SuggestionsView = { categoryId: string; editable: boolean; enabled: boolean; suggestions: Suggestion[] | null; note: string };

export function suggestionsPanel(v: SuggestionsView) {
  const canRun = v.editable && v.enabled;
  if (!v.suggestions && !canRun) return '';
  const base = `/c/${v.categoryId}/suggestions`;
  const swap = 'data-hx-target="#suggestions" data-hx-swap="outerHTML"';
  const action = (kind: string, label: string, s: Suggestion, secondary = false) =>
    `<form method="post" action="${base}/${kind}" data-hx-post="${base}/${kind}" ${swap}>
    <input type="hidden" name="name" value="${e(s.name)}"><input type="hidden" name="reason" value="${e(s.reason)}">
    <input type="hidden" name="source_url" value="${e(s.source_url)}">
    <button class="button${secondary ? ' secondary' : ''}">${label}</button></form>`;
  const card = (s: Suggestion) => `<li><h3>${e(s.name)}</h3><p>${e(s.reason)}</p>
    <a href="${e(s.source_url)}" target="_blank" rel="noopener noreferrer">Source</a>
    ${v.editable ? `<div class="inline-actions">${action('wishlist', 'Add to wishlist', s)}${action('dismiss', 'Not interested', s, true)}</div>` : ''}</li>`;
  const run = canRun ? `<form method="post" action="${base}" data-hx-post="${base}" ${swap} data-hx-disabled-elt="find button">
    <button class="button secondary">${v.suggestions ? 'Refresh suggestions' : 'Suggest similar'}</button>
    <span class="htmx-indicator">Searching. This can take a minute.</span></form>` : '';
  const list = !v.suggestions ? ''
    : v.suggestions.length ? `<ul>${v.suggestions.map(card).join('')}</ul>` : '<p>No suggestions left. Refresh for more.</p>';
  return `<section id="suggestions"><div class="page-heading"><h2>Similar to your collection</h2>${run}</div>
  ${v.note ? notice(v.note) : ''}${list}</section>`;
}
```

- [ ] **Step 4: Run view tests to verify they pass**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 5: Add the panel loader and POST handler to `lib/suggest.ts`**

Change the imports at the top of `lib/suggest.ts` to:

```ts
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ensure, html, HttpError, redirect } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, displayFieldValue, heldStatuses, InputError, value } from './model.ts';
import type { CategoryField, Item, ItemValue, Member } from './model.ts';
import { tagsForItems } from './tags.ts';
import { suggestionsPanel } from './views.ts';
```

Append:

```ts
const configured = () => !!process.env.ANTHROPIC_API_KEY;

// ponytail: loads the profile on each category view for editors; cache held counts if list pages slow down.
export async function suggestionsPanelFor(db: Database, member: Member, categoryId: string, note = '') {
  const editable = canEdit(member, categoryId);
  const cached = await cachedSuggestions(db, categoryId);
  if (!cached && !(editable && configured())) return '';
  const { profile } = await loadProfile(db, categoryId);
  return suggestionsPanel({ categoryId, editable, enabled: configured() && profile.held.length >= MIN_HELD,
    suggestions: cached ? filterSuggestions(cached.suggestions, profile) : null, note });
}

async function runSuggestions(db: Database, categoryId: string) {
  if (!configured()) throw new HttpError(503, 'Suggestions are not set up on this site.');
  const [{ profile, hash }, cached] = await Promise.all([loadProfile(db, categoryId), cachedSuggestions(db, categoryId)]);
  if (profile.held.length < MIN_HELD) throw new HttpError(400, `Add at least ${MIN_HELD} items before asking for suggestions.`);
  const decision = decideRun(cached, hash);
  if (decision === 'wait') return 'Suggestions were updated in the last few minutes. Try again shortly.';
  if (decision === 'cached') return 'Nothing has changed since the last suggestions.';
  let found: Suggestion[];
  try {
    const { fetchSuggestions } = await import('./suggest-claude.ts');
    found = filterSuggestions(await fetchSuggestions(profile), profile);
  } catch (error) {
    console.error(error);
    return `Couldn't get suggestions. Try again.`;
  }
  ensure(await db.from('category_suggestions').upsert({
    category_id: categoryId, items_hash: hash, suggestions: found, created_at: new Date().toISOString(),
  }));
  return found.length ? '' : 'No new suggestions this time.';
}

// POST /c/<category>/suggestions[/wishlist|/dismiss]
export async function suggestionsPost(db: Database, member: Member, categoryId: string, action: string, form: FormData, request: Request) {
  if (!canEdit(member, categoryId)) throw new HttpError(403, 'You have read-only access to this category.');
  let note = '';
  if (action === 'wishlist') {
    const name = value(form, 'name', 160);
    if (!name) throw new InputError('Choose a suggestion first.');
    const reason = value(form, 'reason', 500);
    const source = value(form, 'source_url', 2000);
    const link = /^https?:\/\/\S+$/i.test(source) ? `\n\nSource: <${source}>` : '';
    await addWishlistItem(db, categoryId, name, `Suggested as similar to this collection.\n\n${reason}${link}`);
    note = `Added ${name} to the wishlist.`;
  } else if (action === 'dismiss') {
    const name = value(form, 'name', 200);
    if (!name) throw new InputError('Choose a suggestion first.');
    await dismissSuggestion(db, categoryId, name);
  } else if (action === '') {
    note = await runSuggestions(db, categoryId);
  } else throw new HttpError(404, 'That action is unavailable.');
  if (request.headers.get('HX-Request') !== 'true') return redirect(`/c/${categoryId}#suggestions`);
  return html(await suggestionsPanelFor(db, member, categoryId, note));
}
```

`suggest.ts` imports `views.ts` at runtime, and `views.ts` imports only types from `suggest.ts`. Type imports are erased, so there is no runtime cycle.

- [ ] **Step 6: Append the panel to the category page**

In `lib/collection.ts`, add to the imports:

```ts
import { suggestionsPanelFor } from './suggest.ts';
```

In `categoryList`, replace the final `return html(page(category.name, itemList(...), member));` with:

```ts
  const panel = await suggestionsPanelFor(db, member, categoryId);
  return html(page(category.name, itemList(member, category, fields, items, values, photos, params, result.count ?? 0, pageNumber, PAGE_SIZE,
    (ensure(attachments) ?? []) as Attachment[], tags, filterTags, totals.byCategory.get(categoryId), wornToday) + panel, member));
```

- [ ] **Step 7: Add the route**

In `app/[[...path]]/route.ts`, add to the imports:

```ts
import { suggestionsPost } from '../../lib/suggest.ts';
```

In `POST`, inside `if (section === 'c' && uuid(p1)) {`, add as the first line:

```ts
      if (p2 === 'suggestions' && !p4) return await suggestionsPost(db, member, p1, p3 ?? '', form, request);
```

- [ ] **Step 8: Add the privacy line**

In `lib/views.ts` `privacyPage`, inside the "Services that handle it" `<ul>`, add after the Proton Mail line:

```ts
  <li><strong>Anthropic</strong> receives the titles, text and choice field values and tags of held and wishlist items in a category
  when an editor clicks Suggest similar, and uses them to find similar items. Prices and dates are not sent.</li>
```

- [ ] **Step 9: Run all checks**

Run: `npm test && npm run check && npm run build`
Expected: all tests pass, `tsc` clean, build succeeds.

- [ ] **Step 10: Propose commit message (do not commit)**

```
feat(Suggest): add similar items panel to categories

Editors with 3 or more held items can ask for suggestions. Results are
cached per category and rerun at most every 10 minutes. Cards add a
wishlist item or hide the name for good. Privacy page names Anthropic.
```

---

### Task 6: Live verification

**Files:** none changed unless a bug turns up. Fix it with a failing test first.

This costs a few cents of API usage and needs the user's go-ahead before Step 2.

- [ ] **Step 1: Local stack and key**

Run: `supabase start && supabase db reset`
The user puts `ANTHROPIC_API_KEY` in `.env.local` (never paste it into chat). Then run `npm run dev`.

- [ ] **Step 2: Panel run (ask the user first)**

Sign in as the owner. Open a category with 3 or more owned items. Click "Suggest similar".
Expected: the indicator shows, then within 100 seconds the panel lists up to 5 cards, each with a reason and a working source link. Note the elapsed time.

- [ ] **Step 3: Actions**

- Click "Add to wishlist" on one card. The panel shows "Added ... to the wishlist." and that card is gone. With `Show: Wishlist`, the item is listed, and its journal holds the reason and source.
- Click "Not interested" on another card. It disappears, and stays gone after a reload.
- Click "Refresh suggestions" right away. The panel shows "Suggestions were updated in the last few minutes."

- [ ] **Step 4: Access**

Sign in as a viewer of that category. The cards show with no buttons. A POST to `/c/<id>/suggestions` returns 403.

- [ ] **Step 5: MCP**

With the local MCP endpoint connected to a Claude client, run the `suggest_similar` prompt for the category. Claude should call `collection_profile`, list suggestions, and add one with `add_wishlist_item` after you approve.

- [ ] **Step 6: Final checks and commit message**

Run: `supabase test db && npm test && npm run check && npm run build`
Expected: 6 of 6 database suites, all unit tests, `tsc` and the build pass.

Run `git status` and `git diff --stat`. Propose one commit message covering everything uncommitted:

```
feat(Suggest): suggest similar items from a category

- MCP: collection_profile, add_wishlist_item and a suggest_similar
  prompt
- In-app panel calls claude-opus-5-5 with web search, caches results
  per category and reruns at most every 10 minutes
- Dismissals and the cache sit behind category RLS
- Privacy page names Anthropic and what it receives
```

Deploy notes for the user: set `ANTHROPIC_API_KEY` as a Vercel secret for production. The migration runs on push to main like the others.
