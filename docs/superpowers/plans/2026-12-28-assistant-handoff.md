# Assistant Handoff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace server-side AI calls (saved API keys) with links that open the member's chosen chat assistant, plus a `fill_item_fields` connector tool.

**Architecture:** A pure module `lib/assistants.ts` holds the assistant map, link builder and prompts. `lib/assistant-settings.ts` stores each member's choice in a new `assistant_preferences` table and serves `/assistant`. Item edit and category pages render "Ask <Assistant>" plus "Copy prompt". The assistant works through the existing MCP connector, which gains `fill_item_fields`. Saved-key code, suggestion runs and web-update runs are deleted; their tables stay.

**Tech Stack:** TypeScript on Node 24 (`node --test`), Next.js catch-all route, Supabase (Postgres, RLS, plain-SQL pgTAP-style tests), zod, `@modelcontextprotocol/server`.

**Spec:** `docs/superpowers/specs/2026-12-28-assistant-handoff-design.md`

## Global Constraints

- Never run `git commit`, `git add` or `git push`. Each task ends with a suggested commit message for the owner.
- Migrations additive only. New migration: `supabase/migrations/20261228080000_assistant_preferences.sql`.
- New tables: RLS on, grants revoked from `public` and `anon`.
- Red/green tests. No mocking frameworks; use the `fakeDb` proxy pattern in `test/mcp.test.ts`.
- Assistants: `claude`, `chatgpt`, `grok`, `gemini`, `other`. Default `claude`.
- Prefill URLs: `https://claude.ai/new?q=`, `https://chatgpt.com/?q=`, `https://grok.com/?q=`, `https://gemini.google.com/app?prompt=`; `other` has none.
- `fill_item_fields` fills blank fields only, never overwrites, never changes the title.
- No emails, user IDs, project refs or Vercel IDs in code, docs or commits.
- Copy: no em dashes, use "eg:".
- Unit tests: `npm test`. One file: `node --disable-warning=ExperimentalWarning --test test/<file>.test.ts`.
- DB tests: `DOCKER_HOST=unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}') supabase test db` (run `supabase db reset` first with the same prefix if it fails with "Sign-up is by invitation only").

## File map

| File | Change |
|------|--------|
| `lib/mcp/tools.ts` | Add `fillFromEntries`, `fill` schema, `fill_item_fields` tool, definition, instructions; import `suggestPromptText` from `lib/assistants.ts` |
| `lib/assistants.ts` | Create: assistant map, `assistantLink`, `itemUpdatePrompt`, `suggestPromptText` |
| `supabase/migrations/20261228080000_assistant_preferences.sql` | Create |
| `supabase/tests/assistant_preferences.test.sql` | Create |
| `lib/assistant-settings.ts` | Create: `assistantFor`, `assistantGet`, `assistantPost` |
| `lib/views.ts` | Add `assistantSettings`, `askButtons`, `suggestSection`; change `itemForm`, nav, privacy; delete `aiSettings`, `suggestionsPanel`, `webUpdatePicker` |
| `lib/collection.ts` | Category and edit pages use `askButtons` |
| `app/[[...path]]/route.ts` | `/assistant` routes; drop `/ai`, suggestions, web-update routes |
| `public/site.js` | Copy prompt handler |
| `lib/suggest.ts` | Keep profile and wishlist code only |
| Delete | `lib/ai-keys.ts`, `lib/ai-providers.ts`, `lib/ai-settings.ts`, `lib/suggest-ai.ts`, `lib/web-update.ts`, `test/ai.test.ts`, `test/web-update.test.ts` |
| `test/suggest.test.ts` | Keep `buildProfile` test only |
| `.env.example`, `Setup.md`, `package.json` | Drop `AI_KEYS_SECRET`, `@anthropic-ai/sdk`, `openai` |

---

### Task 1: `fill_item_fields` connector tool

**Files:**
- Modify: `lib/mcp/tools.ts`
- Test: `test/mcp.test.ts`

**Interfaces:**
- Consumes: `fieldsForm`, `fieldList`, `itemRow`, `check`, `ToolError`, `itemLink` (all in `lib/mcp/tools.ts`); `fieldValueFromForm`, `canEdit`, `InputError` from `lib/model.ts`.
- Produces: `fillFromEntries(fields: CategoryField[], existing: ItemValue[], entries: FillEntry[]): { rows: ItemValue[]; filled: string[]; skipped: string[]; rejected: { field: string; reason: string }[] }`; `schemas.fill`; `tools.fill_item_fields`.

- [ ] **Step 1: Write the failing tests**

Append to `test/mcp.test.ts` (uses the existing `fieldRows`, `ID`, `owner`, `fakeDb` in that file):

```ts
test('fillFromEntries fills blank, skips set, rejects bad entries', async () => {
  const { fillFromEntries } = await import('../lib/mcp/tools.ts');
  const out = fillFromEntries(fieldRows as never, [{ field_id: 'f1', value_text: 'old' }], [
    { field: 'reference', value: 'new' },
    { field: 'Purchase price', value: '3900', currency: 'usd' },
    { field: 'Box', value: 'false' },
    { field: 'Caliber', value: '1' },
    { field: 'box', value: 'true' },
    { field: 'Dial', value: 'Green' },
  ]);
  assert.deepEqual(out.filled, ['Purchase price', 'Box']);
  assert.deepEqual(out.skipped, ['Reference']);
  assert.deepEqual(out.rows, [
    { field_id: 'f2', value_number: '3900', value_currency: 'USD' },
    { field_id: 'f3', value_bool: false },
  ]);
  assert.deepEqual(out.rejected.map((r) => r.field), ['Caliber', 'box', 'Dial']);
  assert.match(out.rejected[0].reason, /No field named "Caliber"/);
  assert.match(out.rejected[1].reason, /given twice/);
  assert.match(out.rejected[2].reason, /valid Dial/);
});

test('fillFromEntries rejects bad money, booleans and empty text', async () => {
  const { fillFromEntries } = await import('../lib/mcp/tools.ts');
  const out = fillFromEntries(fieldRows as never, [], [
    { field: 'Purchase price', value: '3900' }, { field: 'Box', value: 'yes' }, { field: 'Reference', value: ' ' },
  ]);
  assert.deepEqual(out.rows, []);
  assert.match(out.rejected[0].reason, /three-letter currency/);
  assert.match(out.rejected[1].reason, /true or false/);
  assert.match(out.rejected[2].reason, /No value given/);
});

test('fill_item_fields: read-only member refused before reading values', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const calls: string[] = [];
  const db = fakeDb({ items: { data: { id: ID, title: 'BB58', category_id: ID, categories: { name: 'Watches' } } } }, calls);
  const viewer = { user_id: 'v', email: 'v@x.test', role: 'member', access: { [ID]: 'viewer' } };
  await assert.rejects(tools.fill_item_fields({ db, member: viewer, origin: 'https://zs.test' } as never,
    { item_id: ID, fields: [{ field: 'Reference', value: '1' }] }), /read-only/);
  assert.deepEqual(calls, ['items']);
});

test('fill_item_fields inserts only blank values and reports each field', async () => {
  const { tools } = await import('../lib/mcp/tools.ts');
  const calls: string[] = [];
  const db = fakeDb({
    items: { data: { id: ID, title: 'BB58', category_id: ID, categories: { name: 'Watches' } } },
    category_fields: { data: fieldRows },
    item_values: { data: [{ field_id: 'f1', value_text: 'old' }] },
  }, calls);
  const out = await tools.fill_item_fields({ db, member: owner, origin: 'https://zs.test' } as never,
    { item_id: ID, fields: [{ field: 'Reference', value: 'x' }, { field: 'Dial', value: 'Blue' }] }) as Record<string, unknown>;
  assert.deepEqual(out.filled, ['Dial']);
  assert.deepEqual(out.skipped, ['Reference']);
  assert.equal(out.link, `https://zs.test/c/${ID}/${ID}#journal`);
  assert.equal(calls.filter((c) => c === 'item_values').length, 2);
});

test('fill schema limits entries', async () => {
  const { schemas, toolNames } = await import('../lib/mcp/tools.ts');
  assert.equal(schemas.fill.safeParse({ item_id: ID, fields: [] }).success, false);
  assert.equal(schemas.fill.safeParse({ item_id: ID, fields: Array(51).fill({ field: 'a', value: 'b' }) }).success, false);
  assert.ok(toolNames.includes('fill_item_fields'));
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --disable-warning=ExperimentalWarning --test test/mcp.test.ts`
Expected: FAIL, `fillFromEntries is not a function` and `tools.fill_item_fields is not a function`.

- [ ] **Step 3: Implement**

In `lib/mcp/tools.ts`:

1. Add `fieldValueFromForm` to the `../model.ts` import on line 7.
2. Above `export const schemas`, add a shared entry schema:

```ts
const fieldEntry = z.object({
  field: z.string().min(1).max(100).describe('Field label in this category, eg: "Reference"'),
  value: z.string().max(10000).describe('Dates as YYYY-MM-DD, booleans as true or false, money as the amount'),
  currency: z.string().max(3).optional().describe('Three-letter currency for money fields, eg: USD'),
});
```

3. In `schemas.owned`, replace the inline `fields: z.array(z.object({...})).max(50).optional(),` with `fields: z.array(fieldEntry).max(50).optional(),`.
4. Add to `schemas` after `merge`:

```ts
  fill: z.object({ item_id: uuid, fields: z.array(fieldEntry).min(1).max(50) }),
```

5. After `fieldsForm`, add:

```ts
export type FillEntry = z.infer<typeof fieldEntry>;

// Blank fields only. Each entry goes through the web form's parser; one bad entry doesn't stop the rest.
export function fillFromEntries(fields: CategoryField[], existing: ItemValue[], entries: FillEntry[]) {
  const set = new Set(existing.map((v) => v.field_id));
  const byLabel = new Map(fields.map((f) => [f.label.trim().toLowerCase(), f]));
  const seen = new Set<string>();
  const rows: ItemValue[] = [];
  const filled: string[] = [];
  const skipped: string[] = [];
  const rejected: { field: string; reason: string }[] = [];
  for (const entry of entries) {
    const key = entry.field.trim().toLowerCase();
    const field = byLabel.get(key);
    const reject = (reason: string) => rejected.push({ field: entry.field.trim(), reason });
    if (!field) {
      reject(`No field named "${entry.field.trim()}". Fields: ${fieldList(fields)}.`);
      continue;
    }
    if (seen.has(key)) {
      reject(`"${field.label}" is given twice.`);
      continue;
    }
    seen.add(key);
    if (set.has(field.id)) {
      skipped.push(field.label);
      continue;
    }
    try {
      const row = fieldValueFromForm({ ...field, required: false }, fieldsForm(fields, 'x', [entry]));
      if (!row) {
        reject(`No value given for ${field.label}.`);
        continue;
      }
      rows.push(row);
      filled.push(field.label);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      reject(error.message);
    }
  }
  return { rows, filled, skipped, rejected };
}
```

6. Add to `tools` after `merge_items`:

```ts
  async fill_item_fields(ctx: Ctx, { item_id, fields: entries }: z.infer<typeof schemas.fill>) {
    const item = await itemRow(ctx.db, item_id);
    if (!canEdit(ctx.member, item.category_id)) throw new ToolError('You have read-only access to this category.');
    const [fieldRes, valueRes] = await Promise.all([
      ctx.db.from('category_fields').select('*').eq('category_id', item.category_id).order('position'),
      ctx.db.from('item_values').select('*').eq('item_id', item_id),
    ]);
    const fieldRows = (check(fieldRes, 'read item details') ?? []) as CategoryField[];
    const values = (check(valueRes, 'read item details') ?? []) as ItemValue[];
    const { rows, filled, skipped, rejected } = fillFromEntries(fieldRows, values, entries);
    if (rows.length) check(await ctx.db.from('item_values').insert(rows.map((r) => ({ ...r, item_id }))), 'fill these details');
    return { item_id, link: itemLink(ctx.origin, item.category_id, item_id), filled, skipped, rejected };
  },
```

7. Add to `definitions` after `merge_items`:

```ts
  { name: 'fill_item_fields', title: 'Fill blank details', input: schemas.fill, annotations: write(true),
    description: 'Fill blank details on an item by label, as get_item and add_owned_item use them. Details that already have a '
      + 'value are skipped, never overwritten; the title never changes. Dates as YYYY-MM-DD, booleans as true or false, money '
      + 'as the amount with a three-letter currency. Returns which details were filled, skipped and rejected with reasons.' },
```

8. Append to `instructions`: `+ ' To fill blank details on an item (eg: after a web search), use fill_item_fields.'`

- [ ] **Step 4: Run to verify they pass**

Run: `node --disable-warning=ExperimentalWarning --test test/mcp.test.ts`
Expected: PASS, all tests.

- [ ] **Step 5: Type check**

Run: `npm run check`
Expected: exit 0.

- [ ] **Step 6: Checkpoint**

Suggested message for the owner:

```
feat(MCP): add fill_item_fields connector tool
```

---

### Task 2: Assistant map, links and prompts

**Files:**
- Create: `lib/assistants.ts`
- Modify: `lib/mcp/tools.ts` (move `suggestPromptText` out)
- Modify: `test/mcp.test.ts` (import `suggestPromptText` from the new module)
- Test: `test/assistants.test.ts`

**Interfaces:**
- Produces:
  - `type Assistant = 'claude' | 'chatgpt' | 'grok' | 'gemini' | 'other'`
  - `DEFAULT_ASSISTANT: Assistant`
  - `assistants: Record<Assistant, { label: string; url: string | null; note: string }>`
  - `isAssistant(v: string): v is Assistant`
  - `assistantLink(a: Assistant, prompt: string): string | null`
  - `itemUpdatePrompt(category: string, item: { id: string; title: string }, fields: CategoryField[], values: ItemValue[]): string`
  - `suggestPromptText(category: string): string` (moved, text unchanged)

- [ ] **Step 1: Write the failing tests**

Create `test/assistants.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

const fields = [
  { id: 'f1', category_id: 'c', label: 'Reference', field_type: 'text', options: null, position: 0, required: false },
  { id: 'f2', category_id: 'c', label: 'Dial', field_type: 'select', options: ['Black', 'Blue'], position: 1, required: false },
  { id: 'f3', category_id: 'c', label: 'Bought', field_type: 'date', options: null, position: 2, required: false },
] as const;

test('assistantLink encodes the prompt per assistant, none for other', async () => {
  const { assistantLink } = await import('../lib/assistants.ts');
  const prompt = 'a&b #1\nc é';
  const enc = encodeURIComponent(prompt);
  assert.equal(assistantLink('claude', prompt), `https://claude.ai/new?q=${enc}`);
  assert.equal(assistantLink('chatgpt', prompt), `https://chatgpt.com/?q=${enc}`);
  assert.equal(assistantLink('grok', prompt), `https://grok.com/?q=${enc}`);
  assert.equal(assistantLink('gemini', prompt), `https://gemini.google.com/app?prompt=${enc}`);
  assert.equal(assistantLink('other', prompt), null);
});

test('isAssistant accepts known names only', async () => {
  const { isAssistant, DEFAULT_ASSISTANT } = await import('../lib/assistants.ts');
  assert.ok(isAssistant('grok'));
  assert.ok(!isAssistant('toString'));
  assert.ok(!isAssistant('anthropic'));
  assert.equal(DEFAULT_ASSISTANT, 'claude');
});

test('itemUpdatePrompt names the item, only blank fields and the tools', async () => {
  const { itemUpdatePrompt } = await import('../lib/assistants.ts');
  const text = itemUpdatePrompt('Watches', { id: 'i1', title: 'Black Bay "58"' }, fields as never, [{ field_id: 'f1', value_text: '79030N' }]);
  assert.match(text, /item i1/);
  assert.match(text, /"Black Bay \\"58\\""/);
  assert.match(text, /"Watches"/);
  assert.ok(!text.includes('- Reference'));
  assert.match(text, /- Dial: one of the options \(Black, Blue\)/);
  assert.match(text, /- Bought: YYYY-MM-DD/);
  for (const tool of ['get_item', 'fill_item_fields', 'import_photos_from_urls', 'move_inbox_photos']) assert.ok(text.includes(tool), tool);
  assert.ok(text.length < 14000);
});

test('itemUpdatePrompt says so when no details are blank', async () => {
  const { itemUpdatePrompt } = await import('../lib/assistants.ts');
  const values = fields.map((f) => ({ field_id: f.id, value_text: 'x' }));
  const text = itemUpdatePrompt('Watches', { id: 'i1', title: 'BB58' }, fields as never, values);
  assert.match(text, /All its details are set/);
  assert.ok(!text.includes('fill_item_fields'));
});
```

In `test/mcp.test.ts`, the test `suggest_similar prompt names the category and both tools` imports `suggestPromptText` from `../lib/mcp/tools.ts`. Change that line to:

```ts
  const { toolNames } = await import('../lib/mcp/tools.ts');
  const { suggestPromptText } = await import('../lib/assistants.ts');
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --disable-warning=ExperimentalWarning --test test/assistants.test.ts test/mcp.test.ts`
Expected: FAIL, cannot find module `../lib/assistants.ts`.

- [ ] **Step 3: Implement**

Create `lib/assistants.ts`:

```ts
import type { CategoryField, ItemValue } from './model.ts';

export type Assistant = 'claude' | 'chatgpt' | 'grok' | 'gemini' | 'other';
export const DEFAULT_ASSISTANT: Assistant = 'claude';

// Only Claude documents its prefill link; the others are observed to work. Copy prompt covers a broken link.
export const assistants: Record<Assistant, { label: string; url: string | null; note: string }> = {
  claude: { label: 'Claude', url: 'https://claude.ai/new?q=', note: 'Add the Zeit Safe connector in Claude first.' },
  chatgpt: { label: 'ChatGPT', url: 'https://chatgpt.com/?q=',
    note: 'Add Zeit Safe as a custom MCP connector. Some plans allow read-only connectors, so filling details and adding photos may not work.' },
  grok: { label: 'Grok', url: 'https://grok.com/?q=', note: 'Add Zeit Safe as a custom connector in Grok first.' },
  gemini: { label: 'Gemini', url: 'https://gemini.google.com/app?prompt=', note: 'Add Zeit Safe as a custom app in Gemini first.' },
  other: { label: 'Other (copy only)', url: null, note: 'Copy the prompt into any assistant connected to Zeit Safe.' },
};

export const isAssistant = (v: string): v is Assistant => Object.hasOwn(assistants, v);

export function assistantLink(a: Assistant, prompt: string) {
  const base = assistants[a].url;
  return base ? base + encodeURIComponent(prompt) : null;
}

const formats: Record<CategoryField['field_type'], string> = {
  text: 'plain text',
  number: 'digits, up to 4 decimals',
  money: 'amount and three-letter currency, eg: 12500 USD',
  date: 'YYYY-MM-DD',
  boolean: 'true or false',
  select: 'one of the options',
};

export function itemUpdatePrompt(category: string, item: { id: string; title: string }, fields: CategoryField[], values: ItemValue[]) {
  const byField = new Map(values.map((v) => [v.field_id, v]));
  // Same rule as fill_item_fields: any saved row counts as set.
  const blank = fields.filter((f) => !byField.has(f.id))
    .map((f) => `- ${f.label}: ${formats[f.field_type]}${f.field_type === 'select' ? ` (${(f.options ?? []).join(', ')})` : ''}`);
  return `In Zeit Safe, item ${item.id} is ${JSON.stringify(item.title)} in my "${category}" category. `
    + 'Look at it with get_item, then use web search to find this exact item (same maker, model and reference, not a similar one).\n\n'
    + (blank.length
      ? `Fill only these blank details with fill_item_fields, in the format shown, and leave out any you can't confirm:\n${blank.join('\n')}\n\n`
      : 'All its details are set.\n\n')
    + 'Then show me up to 6 direct https links to photos of this exact item and ask which to add. '
    + "Add the ones I pick with import_photos_from_urls, then move_inbox_photos to the item's photos.";
}

export const suggestPromptText = (category: string) => `Look at my "${category}" category in Zeit Safe. `
  + 'Find its id with list_categories, then call collection_profile. Suggest about 5 lesser-known makers, artists or models '
  + 'similar in style, era or maker to what I hold, skipping anything I hold, have on my wishlist or dismissed. '
  + 'Give a one-line reason and a source link for each. Then ask which ones to save, and add those with add_wishlist_item, '
  + 'putting the reason and link in note.';
```

In `lib/mcp/tools.ts`: delete the `export const suggestPromptText = ...` block (5 lines) and add `import { suggestPromptText } from '../assistants.ts';` to the imports.

- [ ] **Step 4: Run to verify they pass**

Run: `node --disable-warning=ExperimentalWarning --test test/assistants.test.ts test/mcp.test.ts`
Expected: PASS.

- [ ] **Step 5: Checkpoint**

Run `npm run check` (exit 0). Suggested message:

```
feat(Assistant): add assistant links and prompts
```

---

### Task 3: `assistant_preferences` table

**Files:**
- Create: `supabase/migrations/20261228080000_assistant_preferences.sql`
- Test: `supabase/tests/assistant_preferences.test.sql`

**Interfaces:**
- Produces: table `public.assistant_preferences(user_id uuid pk default auth.uid(), assistant text, updated_at timestamptz)`; authenticated may insert/update `(assistant, updated_at)` on their own row.

- [ ] **Step 1: Write the failing test**

Create `supabase/tests/assistant_preferences.test.sql`:

```sql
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
exception when check_violation or unique_violation then null;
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

rollback;
```

- [ ] **Step 2: Run to verify it fails**

Run: `DOCKER_HOST=unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}') supabase test db`
Expected: FAIL, `relation "public.assistant_preferences" does not exist`.

- [ ] **Step 3: Implement**

Create `supabase/migrations/20261228080000_assistant_preferences.sql`:

```sql
-- Each member's chat assistant for AI buttons. Only its owner can see it.
create table public.assistant_preferences (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  assistant text not null check (assistant in ('claude', 'chatgpt', 'grok', 'gemini', 'other')),
  updated_at timestamptz not null default now()
);

revoke all on public.assistant_preferences from public, anon, authenticated;
grant select, insert (assistant, updated_at), update (assistant, updated_at), delete
  on public.assistant_preferences to authenticated;

alter table public.assistant_preferences enable row level security;

create policy assistant_preferences_own on public.assistant_preferences for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
```

- [ ] **Step 4: Run to verify it passes**

Run: `DOCKER_HOST=unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}') supabase db reset && DOCKER_HOST=unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}') supabase test db`
Expected: PASS, all files including `assistant_preferences.test.sql`.

- [ ] **Step 5: Checkpoint**

Suggested message:

```
feat(Assistant): store each member's assistant
```

---

### Task 4: Assistant settings page

**Files:**
- Create: `lib/assistant-settings.ts`
- Modify: `lib/views.ts` (add `assistantSettings`; nav link)
- Modify: `app/[[...path]]/route.ts`
- Test: `test/assistants.test.ts`

**Interfaces:**
- Consumes: `assistants`, `isAssistant`, `DEFAULT_ASSISTANT`, `Assistant` from `lib/assistants.ts`.
- Produces: `assistantFor(db: Database, userId: string): Promise<Assistant>`; `assistantGet(db, member, url)`; `assistantPost(db, member, form)`; view `assistantSettings(current: Assistant, connector: string, message?: string): string`.

- [ ] **Step 1: Write the failing tests**

Append to `test/assistants.test.ts`:

```ts
test('assistantSettings checks the current choice and shows the connector URL', async () => {
  const { assistantSettings } = await import('../lib/views.ts');
  const out = assistantSettings('grok', 'https://zs.test/mcp', 'Grok saved.');
  assert.match(out, /value="grok" checked/);
  assert.ok(!/value="claude" checked/.test(out));
  assert.match(out, /https:\/\/zs\.test\/mcp/);
  assert.match(out, /Grok saved\./);
  assert.match(out, /read-only connectors/);
});

test('assistantPost refuses an unknown assistant before touching the database', async () => {
  const { assistantPost } = await import('../lib/assistant-settings.ts');
  const form = new FormData();
  form.set('assistant', 'anthropic');
  await assert.rejects(assistantPost({} as never, { user_id: 'u' } as never, form), /Choose an assistant/);
});

test('assistantFor falls back to Claude without a saved row', async () => {
  const { assistantFor } = await import('../lib/assistant-settings.ts');
  const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) };
  assert.equal(await assistantFor(db as never, 'u'), 'claude');
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --disable-warning=ExperimentalWarning --test test/assistants.test.ts`
Expected: FAIL, `assistantSettings is not a function` and cannot find `../lib/assistant-settings.ts`.

- [ ] **Step 3: Implement**

Create `lib/assistant-settings.ts`:

```ts
import { assistants, DEFAULT_ASSISTANT, isAssistant } from './assistants.ts';
import type { Assistant } from './assistants.ts';
import { ensure, html, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, value } from './model.ts';
import type { Member } from './model.ts';
import { assistantSettings, page } from './views.ts';

export async function assistantFor(db: Database, userId: string): Promise<Assistant> {
  const row = ensure(await db.from('assistant_preferences').select('assistant').eq('user_id', userId).maybeSingle()) as
    { assistant: string } | null;
  return row && isAssistant(row.assistant) ? row.assistant : DEFAULT_ASSISTANT;
}

const connectorUrl = () => `${new URL(process.env.APP_ORIGIN || 'http://localhost:3000').origin}/mcp`;

// GET /assistant
export async function assistantGet(db: Database, member: Member, url: URL) {
  const current = await assistantFor(db, member.user_id);
  return html(page('Assistant', assistantSettings(current, connectorUrl(), url.searchParams.get('message')?.slice(0, 240)), member, true));
}

// POST /assistant
export async function assistantPost(db: Database, member: Member, form: FormData) {
  const choice = value(form, 'assistant', 20);
  if (!isAssistant(choice)) throw new InputError('Choose an assistant.');
  ensure(await db.from('assistant_preferences').upsert({ assistant: choice, updated_at: new Date().toISOString() }, { onConflict: 'user_id' }));
  return redirect(`/assistant?${new URLSearchParams({ message: `${assistants[choice].label} saved.` })}`);
}
```

In `lib/views.ts`:

1. Add imports: `import { assistantLink, assistants } from './assistants.ts';` and `import type { Assistant } from './assistants.ts';`
2. In the nav (line 41), replace `<a href="/ai">AI provider</a>` with `<a href="/assistant">Assistant</a>`.
3. Add after `aiSettings` (which Task 6 deletes):

```ts
export function assistantSettings(current: Assistant, connector: string, message?: string) {
  const options = (Object.keys(assistants) as Assistant[]).map((a) => `<label class="check"><input type="radio" name="assistant" value="${a}"${
    a === current ? ' checked' : ''}> ${e(assistants[a].label)}</label><p><small>${e(assistants[a].note)}</small></p>`).join('');
  return `<div class="page-heading"><h1>Assistant</h1></div>${message ? notice(message) : ''}
  <p>Update from the web and Suggest similar open your chat assistant with a ready prompt. It does the work through the
  Zeit Safe connector, on your own plan.</p>
  <p>Connector URL: <code>${e(connector)}</code></p>
  <form method="post" action="/assistant">${options}<button class="button">Save</button></form>`;
}
```

In `app/[[...path]]/route.ts`:

1. Add `import { assistantGet, assistantPost } from '../../lib/assistant-settings.ts';`
2. Next to the `section === 'ai' && !p1` GET line (79), add: `if (section === 'assistant' && !p1) return await assistantGet(db, member, url);`
3. Next to the `section === 'ai' && p1 && !p2` POST line (116), add: `if (section === 'assistant' && !p1) return await assistantPost(db, member, form);`

- [ ] **Step 4: Run to verify they pass**

Run: `node --disable-warning=ExperimentalWarning --test test/assistants.test.ts && npm run check`
Expected: PASS, exit 0.

- [ ] **Step 5: Checkpoint**

Suggested message:

```
feat(Assistant): add assistant settings page
```

---

### Task 5: Ask buttons replace web update and suggestion runs

**Files:**
- Modify: `lib/views.ts` (`askButtons`, `suggestSection`, `itemForm`)
- Modify: `lib/collection.ts`
- Modify: `public/site.js`
- Modify: `app/[[...path]]/route.ts`
- Modify: `lib/suggest.ts`
- Delete: `lib/web-update.ts`, `test/web-update.test.ts`
- Modify: `test/suggest.test.ts`
- Test: `test/assistants.test.ts`

**Interfaces:**
- Consumes: `assistantFor` (Task 4); `itemUpdatePrompt`, `suggestPromptText`, `assistantLink` (Task 2).
- Produces: `askButtons(assistant: Assistant, prompt: string): string`; `suggestSection(ask: string): string`; `itemForm(category, fields, current?, message = '', note = '', ask = '')`.

- [ ] **Step 1: Write the failing tests**

Append to `test/assistants.test.ts`:

```ts
test('askButtons links to the assistant and always offers Copy prompt', async () => {
  const { askButtons } = await import('../lib/views.ts');
  const out = askButtons('claude', 'Find "x" & <y>');
  assert.match(out, /href="https:\/\/claude\.ai\/new\?q=Find%20%22x%22%20%26%20%3Cy%3E"/);
  assert.match(out, />Ask Claude</);
  assert.match(out, /target="_blank" rel="noopener noreferrer"/);
  assert.match(out, /data-copy="Find &quot;x&quot; &amp; &lt;y&gt;"/);
  const other = askButtons('other', 'p');
  assert.ok(!other.includes('<a '));
  assert.match(other, /Copy prompt/);
});

test('itemForm shows the ask section only when editing with buttons', async () => {
  const { itemForm } = await import('../lib/views.ts');
  const category = { id: 'c', name: 'Watches' } as never;
  const item = { item: { id: 'i', title: 'BB58' } as never, values: [] };
  assert.ok(!itemForm(category, [], item).includes('Update from the web'));
  assert.match(itemForm(category, [], item, '', '', '<p>ASK</p>'), /Update from the web[\s\S]*<p>ASK<\/p>/);
  assert.ok(!itemForm(category, [], item, '', '', '<p>ASK</p>').includes('/web-update'));
});

test('suggestSection wraps the buttons', async () => {
  const { suggestSection } = await import('../lib/views.ts');
  assert.match(suggestSection('<p>ASK</p>'), /id="suggestions"[\s\S]*Similar to your collection[\s\S]*<p>ASK<\/p>/);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --disable-warning=ExperimentalWarning --test test/assistants.test.ts`
Expected: FAIL, `askButtons is not a function`, and the `itemForm` test fails because it still renders the `/web-update` form.

- [ ] **Step 3: Views**

In `lib/views.ts`:

1. Add after `assistantSettings`:

```ts
export function askButtons(assistant: Assistant, prompt: string) {
  const link = assistantLink(assistant, prompt);
  return `<p class="inline-actions">${link ? `<a class="button secondary" href="${e(link)}" target="_blank" rel="noopener noreferrer">Ask ${
    e(assistants[assistant].label)}</a>` : ''}<button type="button" class="button secondary" data-copy="${e(prompt)}">Copy prompt</button></p>`;
}

export const suggestSection = (ask: string) => `<section id="suggestions" class="section"><h2>Similar to your collection</h2>
  <p>Ask your assistant for lesser-known makers, artists or models like the ones you hold. It can save picks to your wishlist.</p>${ask}</section>`;
```

2. Change `itemForm` signature to `(category: Category, fields: CategoryField[], current?: { item: Item; values: ItemValue[] }, message = '', note = '', ask = '')` and replace the trailing web-update form:

```ts
    </form>${item?.id && ask ? `
    <section class="section"><h2>Update from the web</h2>
      <p>Ask your assistant to fill blank details and find photos. Details already set are kept.</p>${ask}</section>` : ''}`;
```

3. Delete `SuggestionsView`, `suggestionsPanel` and `webUpdatePicker`, and the `Suggestion` type import on line 7.

- [ ] **Step 4: Pages**

In `lib/collection.ts`:

1. Replace `import { suggestionsPanelFor } from './suggest.ts';` with:

```ts
import { assistantFor } from './assistant-settings.ts';
import { itemUpdatePrompt, suggestPromptText } from './assistants.ts';
```

2. Add `askButtons, suggestSection` to the `./views.ts` import.
3. In the category handler, replace `const panel = await suggestionsPanelFor(db, member, categoryId);` with:

```ts
  const panel = canEdit(member, categoryId) ? suggestSection(askButtons(await assistantFor(db, member.user_id), suggestPromptText(category.name))) : '';
```

4. In `itemGet`, replace the edit return with:

```ts
    const values = (ensure(await getValues(db, id)) ?? []) as ItemValue[];
    const ask = askButtons(await assistantFor(db, member.user_id), itemUpdatePrompt(category.name, item, fields, values));
    return html(page(`Edit ${item.title}`, itemForm(category, fields, { item, values }, '', url.searchParams.get('message')?.slice(0, 240), ask), member));
```

In `public/site.js`, append:

```js
document.addEventListener('click', async (event) => {
  const button = event.target instanceof Element && event.target.closest('button[data-copy]');
  if (!button) return;
  try {
    await navigator.clipboard.writeText(button.dataset.copy);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Copy failed';
  }
});
```

- [ ] **Step 5: Remove server runs**

In `app/[[...path]]/route.ts`, delete:
- `import { webUpdatePhotosPost, webUpdatePost } from '../../lib/web-update.ts';`
- `import { suggestionsPost } from '../../lib/suggest.ts';`
- the `p2 === 'suggestions'` line (124)
- both `p3 === 'web-update'` lines (136, 137)

Delete `lib/web-update.ts` and `test/web-update.test.ts`.

Reduce `lib/suggest.ts` to the profile and wishlist code. The file becomes:

```ts
import { ensure, HttpError } from './http.ts';
import type { Database } from './http.ts';
import { displayFieldValue, heldStatuses } from './model.ts';
import type { CategoryField, Item, ItemValue } from './model.ts';
import { tagsForItems } from './tags.ts';

export type ProfileItem = { title: string; details: Record<string, string>; tags: string[] };
export type Profile = { category: string; held: ProfileItem[]; wishlist: string[]; dismissed: string[] };

const isHeld = (i: Pick<Item, 'status'>) => heldStatuses.includes(i.status ?? 'owned');

// (keep buildProfile exactly as it is today)

// ponytail: first 200 held and wishlist items only; page through them if a category outgrows that.
export async function loadProfile(db: Database, categoryId: string) {
  // (keep the body as it is today, but return only { profile: buildProfile(...) }; drop hash)
}

// (keep addWishlistItem exactly as it is today)
```

Concretely: delete `createHash` and `z` imports, `aiKeysConfigured`/`decryptKey`/`userCredential`/`html`/`redirect`/`canEdit`/`InputError`/`value`/`Member`/`suggestionsPanel` imports, `Suggestion`, `CachedSuggestions`, `MIN_HELD`, `RERUN_MS`, `norm`, `itemsHash`, `filterSuggestions`, `reply`, `parseSuggestions`, `decideRun`, `suggestionPrompt`, `cachedSuggestions`, `dismissSuggestion`, `suggestionsPanelFor`, `runSuggestions`, `releaseRun`, `suggestionsPost`. In `loadProfile`, change the return to `return { profile: buildProfile(cat.name, (ensure(fields) ?? []) as CategoryField[], rows, values, tags, dismissed) };`.

In `test/suggest.test.ts`, keep only the imports and the `buildProfile keeps held text and select values...` test; delete the rest.

- [ ] **Step 6: Run everything**

Run: `npm test && npm run check`
Expected: PASS, exit 0. If `check` reports unused or missing imports, fix only those.

- [ ] **Step 7: Checkpoint**

Suggested message:

```
feat(Assistant): open the chosen assistant for AI

Update from the web and Suggest similar now open the member's chat
assistant with a ready prompt, plus Copy prompt. The server-side web
update and suggestion runs are removed.
```

---

### Task 6: Remove saved AI keys

**Files:**
- Delete: `lib/ai-keys.ts`, `lib/ai-providers.ts`, `lib/ai-settings.ts`, `lib/suggest-ai.ts`, `test/ai.test.ts`
- Modify: `lib/views.ts`, `app/[[...path]]/route.ts`, `.env.example`, `Setup.md`, `package.json`, `package-lock.json`

- [ ] **Step 1: Delete code**

1. Delete the five files above.
2. `app/[[...path]]/route.ts`: delete `import { aiGet, aiPost } from '../../lib/ai-settings.ts';` and the two `section === 'ai'` lines.
3. `lib/views.ts`: delete the `providers`/`Provider` imports (lines 3-4) and `aiSettings`.
4. Privacy text in `lib/views.ts`: replace the `<li><strong>The AI provider a member chooses</strong> ... stored encrypted.</li>` item with:

```html
  <li><strong>The chat assistant a member chooses</strong> (eg: Claude, ChatGPT, Grok or Gemini) receives a prompt with an item's
  title, category and blank detail names, or a category name, only when the member opens or pastes it. Anything else it reads
  goes through the Zeit Safe connector, as above.</li>
```

5. `.env.example`: delete the two comment lines and `AI_KEYS_SECRET=` (lines 6-8; read the file first to confirm the exact lines).
6. `Setup.md`: delete the `AI_KEYS_SECRET` table row (line 35).
7. Run `/opt/homebrew/bin/npm uninstall @anthropic-ai/sdk openai`.

- [ ] **Step 2: Confirm nothing references removed code**

Run: `grep -rnE "ai-keys|ai-providers|ai-settings|suggest-ai|web-update\.ts|AI_KEYS_SECRET|@anthropic-ai/sdk|from 'openai'|href=\"/ai\"" lib app test public .env.example Setup.md package.json`
Expected: no output.

- [ ] **Step 3: Full checks**

Run: `npm run check && npm test && npm run build`
Then: `DOCKER_HOST=unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}') supabase test db`
Expected: all pass. Old pgTAP tests (`suggestions.test.sql`, `web_update.test.sql`) still pass because their tables remain.

- [ ] **Step 4: Checkpoint**

Suggested message:

```
refactor(AI): remove saved AI provider keys

Members' API keys, the key settings page and provider SDKs go away now
that AI work runs in the member's own assistant. Tables stay until a
later drop migration.
```

---

### Task 7: Local smoke and handoff

- [ ] **Step 1: Run the app locally** against the local Supabase stack (never `.env.local` pointing at production). Sign in, open `/assistant`, pick Grok, save; confirm the notice and checked radio.
- [ ] **Step 2:** Open an item's edit page; confirm "Ask Grok" opens `grok.com/?q=...` with the prompt, and Copy prompt says "Copied".
- [ ] **Step 3:** Open a category as an editor; confirm the Similar section; as a viewer, confirm it is absent.
- [ ] **Step 4:** Update `.HANDOFF.md`: state, live checks (Claude end to end with `fill_item_fields`; Suggest similar saving one wishlist item), owner can delete `AI_KEYS_SECRET` from Vercel after deploy, later drop migration for `ai_credentials`, `category_suggestions`, `suggestion_dismissals`, `item_web_updates`.
- [ ] **Step 5:** Hand the owner one combined commit message covering all uncommitted changes (`git status`, `git diff --stat`).
