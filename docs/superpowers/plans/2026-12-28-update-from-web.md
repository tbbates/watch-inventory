# Update From the Web Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An editor clicks "Update from the web" on an item; their AI provider fills blank details and adds photos.

**Architecture:** A per-item cooldown table plus claim RPC caps spend. `lib/suggest-ai.ts` gains a generic `askWithSearch(credential, prompt)` that suggestions also use. `lib/web-update.ts` holds the prompt, reply parsing, value validation (through the existing `fieldValueFromForm`), image split, and the two POST handlers. Downloads reuse `checkImageUrl`, `fetchImage`, `saveToInbox`, `moveInboxPhotos`.

**Tech Stack:** Next.js route handler, Supabase Postgres (RLS, SQL tests), zod 4, `node --test`.

## Global Constraints

- Migrations additive. New tables: RLS on, grants revoked from `public` and `anon`.
- Never log keys or user data; log provider, error name, status, message only.
- `fetchImage` does not validate; `checkImageUrl` must run first.
- Only blank fields fill; the title never changes.
- 6 or fewer images download directly; more than 6 shows a picker; at most 6 ticked; at most 20 URLs considered.
- Picker thumbnails: `referrerpolicy="no-referrer"`.
- Cooldown: 10 minutes per item; the cooldown stands after a failed run.
- No AI fingerprints, no emojis or em dashes in code or copy.
- Before a PR: `npm run check`, `npm test`, `npm run build`, `supabase test db`.

Cover note: item views already treat the earliest photo as the cover when none is marked, so no explicit cover update is needed.

---

### Task 1: Cooldown table and claim RPC

**Files:**
- Create: `supabase/migrations/20261228070000_item_web_updates.sql`
- Create: `supabase/tests/web_update.test.sql`

**Interfaces:**
- Produces: `public.claim_item_web_update(p_item_id uuid) returns boolean`.

- [ ] **Step 1: Failing SQL test** (`supabase/tests/web_update.test.sql`): owner, editor, viewer; one category and item. Viewer claim returns false or errors. Editor claim returns true, second claim false. Backdate `ran_at` 11 minutes, claim true again. TAP plan lines `1..1` / `ok 1`.
- [ ] **Step 2:** `supabase test db` fails (function missing).
- [ ] **Step 3: Migration**

```sql
-- One web update per item per 10 minutes caps AI spend.
create table public.item_web_updates (
  item_id uuid primary key references public.items (id) on delete cascade,
  ran_at timestamptz not null default now()
);
revoke all on public.item_web_updates from public, anon, authenticated;
grant select, insert (item_id), update (ran_at) on public.item_web_updates to authenticated;
alter table public.item_web_updates enable row level security;
create policy item_web_updates_view on public.item_web_updates for select to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
create policy item_web_updates_create on public.item_web_updates for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));
create policy item_web_updates_update on public.item_web_updates for update to authenticated
  using ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))))
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id))));

-- True when no web update ran for the item in the last 10 minutes. Runs as the caller.
create function public.claim_item_web_update(p_item_id uuid)
returns boolean language sql security invoker set search_path = '' as $$
  with claimed as (
    insert into public.item_web_updates (item_id) values (p_item_id)
    on conflict (item_id) do update set ran_at = now()
      where public.item_web_updates.ran_at < now() - interval '10 minutes'
    returning 1)
  select exists (select 1 from claimed);
$$;
revoke all on function public.claim_item_web_update(uuid) from public, anon;
grant execute on function public.claim_item_web_update(uuid) to authenticated;
```

- [ ] **Step 4:** `supabase db reset && supabase test db` pass.

### Task 2: Prompt, parsing, validation, provider call

**Files:**
- Create: `lib/web-update.ts`, `test/web-update.test.ts`
- Modify: `lib/suggest-ai.ts`

**Interfaces:**
- Produces: `askWithSearch(credential: Credential, prompt: string): Promise<string>`;
  `webUpdatePrompt(category: string, title: string, fields: CategoryField[], values: ItemValue[]): string`;
  `parseWebUpdate(text: string): { values: Record<string, string>; images: string[] } | null`;
  `valuesToFill(fields: CategoryField[], existing: ItemValue[], proposed: Record<string, string>): ItemValue[]`;
  `splitImages(urls: string[]): { direct: string[]; pick: string[] }`.

- [ ] **Step 1: Failing tests** for `valuesToFill` (text, number, money `12500 USD`, date, boolean yes/no, select case-insensitive stored with option spelling, invalid dropped, existing skipped, unknown label dropped), `parseWebUpdate` (plain, in prose, garbage null, non-string values dropped), `splitImages` (dedupe, non-https dropped, 6 direct, 7 pick, 20 cap), and `webUpdatePrompt` (lists field labels, types, options, current values; asks for the JSON shape).
- [ ] **Step 2:** `node --test test/web-update.test.ts` fails.
- [ ] **Step 3:** Implement. `valuesToFill` builds a `FormData` per field and calls `fieldValueFromForm`, catching `InputError`. Money splits `^(\d+(?:\.\d{1,2})?)\s*([A-Za-z]{3})$`. Boolean sets the field id only for yes/true. In `lib/suggest-ai.ts`, rename the provider calls to return text and export `askWithSearch`; `fetchSuggestions` becomes `read(await askWithSearch(credential, suggestionPrompt(profile)))`.
- [ ] **Step 4:** tests, `npm test`, `npm run check` pass.

### Task 3: Handlers, views, routes

**Files:**
- Modify: `lib/web-update.ts`, `lib/views.ts`, `app/[[...path]]/route.ts`, `test/web-update.test.ts`

**Interfaces:**
- Consumes: Task 1 RPC, Task 2 functions.
- Produces: `webUpdatePost(db, member, categoryId, itemId)` and `webUpdatePhotosPost(db, member, categoryId, itemId, form)`; views `webUpdatePicker(category, item, urls, summary)` and an item page button posting to `/c/<category>/<item>/web-update`.

- [ ] **Step 1: Failing tests:** button shown to editors only; picker has one checkbox per URL, `referrerpolicy="no-referrer"`, posts to `/web-update/photos`; `webUpdatePhotosPost` refuses more than 6 ticked and private URLs without touching the network; viewer gets 403.
- [ ] **Step 2:** tests fail.
- [ ] **Step 3:** Implement per spec flow: credential, claim, prompt, `askWithSearch`, parse, `valuesToFill` then insert, `splitImages`; direct downloads via `Promise.allSettled` each `checkImageUrl` then `fetchImage` then `saveToInbox`, then one `moveInboxPhotos` call to `{ kind: 'photos', item_id }`; picker when `pick` is non-empty. Redirect with summary. Routes: POST `uuid(p2) && p3 === 'web-update' && !p4` and `p4 === 'photos'`.
- [ ] **Step 4:** `npm test`, `npm run check`, `npm run build`, `supabase test db` pass.
