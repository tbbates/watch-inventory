# Per-User AI Providers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the site-wide `ANTHROPIC_API_KEY` with a per-member AI provider key (Anthropic, OpenAI or xAI), stored encrypted, used by the "Suggest similar" panel.

**Architecture:** `lib/ai-keys.ts` encrypts and decrypts keys (pure, `node:crypto`). `lib/ai-providers.ts` lists the providers and their fixed models. `lib/suggest-ai.ts` (renamed from `lib/suggest-claude.ts`) calls whichever provider a member chose, and checks a key on save. `lib/ai-settings.ts` serves the `/ai` page and loads a member's credential. A new `ai_credentials` table, readable only by its owner, holds the ciphertext.

**Tech Stack:** Next.js 16 route handlers, htmx 2, Supabase RLS, `@anthropic-ai/sdk`, `openai` (new), `node:crypto`, zod 4, `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-28-similar-suggestions-design.md`, section "Revision, Dec 28". Continues `docs/superpowers/plans/2026-12-28-similar-suggestions.md` (Tasks 1 to 5 are done; its Task 6 is replaced by Task 11 here).

## Global Constraints

- Never run `git commit`, `git add`, `git stash` or `git push`. Each task ends by proposing a commit message. The user commits.
- Supabase commands need `DOCKER_HOST=unix:///var/folders/gc/rxmbjjsj6714psytcrsgg0j40000gn/T/podman/podman-machine-default-api.sock` and `/opt/homebrew/bin/supabase`. The local stack is running; `db reset` and `test db` are fine; never start or stop it.
- Providers and fixed models (copy verbatim):
  - `anthropic`: label `Anthropic (Claude)`, model `claude-opus-5-5`, tool `web_search_20260318` with `max_uses: 5`, beta `server-side-fallback-2026-07-01` with `fallbacks: 'default'`.
  - `openai`: label `OpenAI (ChatGPT)`, model `gpt-6.3-astra`, Responses API, `tools: [{ type: 'web_search' }]`, reply from `output_text`.
  - `xai`: label `xAI (Grok)`, model `grok-4.7`, same Responses API code via the `openai` SDK with `baseURL: 'https://api.x.ai/v1'`.
- Encryption: AES-256-GCM, 12-byte random IV, member user id as associated data, server secret `AI_KEYS_SECRET` (32 bytes, base64). Stored format `v1:<iv b64>:<tag b64>:<ciphertext b64>`.
- Keys are never rendered back, logged or put in an error message. The page shows only the last 4 characters.
- The whole provider call keeps the 100 second deadline (route `maxDuration` is 120).
- No new CSS. No network calls in tests.
- Comments short, English, no AI fingerprints.

**Unverified values (the user should confirm):** the model ids `gpt-6.3-astra` and `grok-4.7` come from web search snippets; the docs pages couldn't be fetched this session. The save-time key check retrieves the fixed model, so a wrong id shows up as "model not available" on the first save rather than as a failed run.

---

## File Structure

- Create `lib/ai-keys.ts`: `encryptKey`, `decryptKey`, `keyHint`, `aiKeysConfigured`.
- Create `lib/ai-providers.ts`: `Provider`, `providers`, `isProvider`, `keyCheckMessage`.
- Rename `lib/suggest-claude.ts` to `lib/suggest-ai.ts`: `fetchSuggestions(profile, credential)`, `checkKey(provider, apiKey)`.
- Create `lib/ai-settings.ts`: `userCredential`, `aiGet`, `aiPost`.
- Create `supabase/migrations/20261228030000_ai_credentials.sql` and `supabase/tests/ai_credentials.test.sql`.
- Create `test/ai.test.ts`.
- Modify `lib/suggest.ts` (credential instead of env key), `lib/views.ts` (`aiSettings` view, nav link, panel hint, privacy line), `app/[[...path]]/route.ts` (`/ai` routes), `test/suggest.test.ts`, `package.json`.

---

### Task 7: Key encryption

**Files:**
- Create: `lib/ai-keys.ts`
- Test: `test/ai.test.ts`

**Interfaces:**
- Produces:
  - `encryptKey(plain: string, userId: string, secret?: string): string`
  - `decryptKey(stored: string, userId: string, secret?: string): string` (throws on tamper, wrong user or wrong secret)
  - `keyHint(plain: string): string` (last 4 characters, trimmed)
  - `aiKeysConfigured(): boolean` (true when `AI_KEYS_SECRET` decodes to 32 bytes)
  - `secret` defaults to `process.env.AI_KEYS_SECRET`.

- [ ] **Step 1: Write the failing tests**

Create `test/ai.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

const secret = Buffer.alloc(32, 7).toString('base64');
const other = Buffer.alloc(32, 9).toString('base64');
const user = '00000000-0000-0000-0000-000000000001';

test('encryptKey round-trips and never stores the key in the clear', async () => {
  const { encryptKey, decryptKey } = await import('../lib/ai-keys.ts');
  const stored = encryptKey('sk-test-abcd1234', user, secret);
  assert.match(stored, /^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.ok(!stored.includes('abcd1234'));
  assert.notEqual(encryptKey('sk-test-abcd1234', user, secret), stored);
  assert.equal(decryptKey(stored, user, secret), 'sk-test-abcd1234');
});

test('decryptKey fails on tamper, another user, another secret or junk', async () => {
  const { encryptKey, decryptKey } = await import('../lib/ai-keys.ts');
  const stored = encryptKey('sk-test-abcd1234', user, secret);
  const [v, iv, tag, data] = stored.split(':');
  const flipped = Buffer.from(data, 'base64');
  flipped[0] ^= 1;
  assert.throws(() => decryptKey([v, iv, tag, flipped.toString('base64')].join(':'), user, secret));
  assert.throws(() => decryptKey(stored, '00000000-0000-0000-0000-000000000002', secret));
  assert.throws(() => decryptKey(stored, user, other));
  assert.throws(() => decryptKey('v2:a:b:c', user, secret));
  assert.throws(() => decryptKey('nonsense', user, secret));
});

test('a secret that is not 32 bytes is refused', async () => {
  const { encryptKey } = await import('../lib/ai-keys.ts');
  assert.throws(() => encryptKey('k', user, Buffer.alloc(16).toString('base64')), /AI_KEYS_SECRET/);
  assert.throws(() => encryptKey('k', user, ''), /AI_KEYS_SECRET/);
});

test('keyHint shows only the last 4 characters', async () => {
  const { keyHint } = await import('../lib/ai-keys.ts');
  assert.equal(keyHint('  sk-test-abcd1234 '), '1234');
  assert.equal(keyHint('ab'), 'ab');
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 4 new tests fail with `Cannot find module '.../lib/ai-keys.ts'`.

- [ ] **Step 3: Write `lib/ai-keys.ts`**

```ts
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

function secretKey(secret = process.env.AI_KEYS_SECRET ?? '') {
  const key = Buffer.from(secret, 'base64');
  if (key.length !== 32) throw new Error('AI_KEYS_SECRET must be 32 bytes, base64 encoded.');
  return key;
}

export const aiKeysConfigured = () => {
  try {
    secretKey();
    return true;
  } catch {
    return false;
  }
};

// The user id is associated data, so a ciphertext can't be moved to another member's row.
export function encryptKey(plain: string, userId: string, secret?: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey(secret), iv);
  cipher.setAAD(Buffer.from(userId));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

export function decryptKey(stored: string, userId: string, secret?: string) {
  const [version, iv, tag, data] = stored.split(':');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('Unreadable stored key.');
  const decipher = createDecipheriv('aes-256-gcm', secretKey(secret), Buffer.from(iv, 'base64'));
  decipher.setAAD(Buffer.from(userId));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

export const keyHint = (plain: string) => plain.trim().slice(-4);
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test && npm run check`
Expected: all pass, `tsc` clean.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(AI): encrypt member API keys

AES-256-GCM with a server secret and the member's id as associated
data, so a stored key can't be read or moved without both.
```

---

### Task 8: `ai_credentials` table

**Files:**
- Create: `supabase/migrations/20261228030000_ai_credentials.sql`
- Test: `supabase/tests/ai_credentials.test.sql`

**Interfaces:**
- Produces: table `public.ai_credentials (user_id uuid pk default auth.uid(), provider text, key_ciphertext text, key_hint text, updated_at timestamptz)`. A member can select, insert, update and delete only their own row.

- [ ] **Step 1: Write the failing test**

Create `supabase/tests/ai_credentials.test.sql`:

```sql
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `supabase test db`
Expected: `ai_credentials.test.sql` fails with `relation "public.ai_credentials" does not exist`. The other 6 suites pass.

- [ ] **Step 3: Write the migration**

Create `supabase/migrations/20261228030000_ai_credentials.sql`:

```sql
-- One AI provider key per member, encrypted by the app. Only its owner can see it.
create table public.ai_credentials (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai', 'xai')),
  key_ciphertext text not null check (key_ciphertext like 'v1:%' and length(key_ciphertext) <= 2000),
  key_hint text not null check (length(key_hint) between 1 and 4),
  updated_at timestamptz not null default now()
);

revoke all on public.ai_credentials from public, anon, authenticated;
grant select, insert (provider, key_ciphertext, key_hint), update (provider, key_ciphertext, key_hint, updated_at), delete
  on public.ai_credentials to authenticated;

alter table public.ai_credentials enable row level security;

create policy ai_credentials_own on public.ai_credentials for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
```

The member's attempt to insert with an explicit `user_id` fails on the column grant (`insufficient_privilege`), which the test expects.

- [ ] **Step 4: Run tests to verify they pass**

Run: `supabase db reset && supabase test db`
Expected: 7 of 7 suites pass.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(AI): add per-member AI credentials table

One encrypted key per member. RLS limits every read and write to the
row's owner.
```

---

### Task 9: Providers and the multi-provider call

**Files:**
- Create: `lib/ai-providers.ts`
- Rename and rewrite: `lib/suggest-claude.ts` to `lib/suggest-ai.ts` (use `mv`, never `git mv`)
- Modify: `package.json`, `package-lock.json`
- Test: `test/ai.test.ts`

**Interfaces:**
- Consumes: `Profile`, `Suggestion`, `suggestionPrompt`, `parseSuggestions` from `lib/suggest.ts`.
- Produces:
  - `lib/ai-providers.ts`: `type Provider = 'anthropic' | 'openai' | 'xai'`; `providers: Record<Provider, { label: string; model: string; baseURL?: string }>`; `isProvider(value: string): value is Provider`; `type KeyCheck = 'ok' | 'bad_key' | 'no_model' | 'unreachable'`; `keyCheckMessage(result: KeyCheck, provider: Provider): string`.
  - `lib/suggest-ai.ts`: `type Credential = { provider: Provider; apiKey: string }`; `fetchSuggestions(profile: Profile, credential: Credential): Promise<Suggestion[]>`; `checkKey(provider: Provider, apiKey: string): Promise<KeyCheck>`.

`lib/suggest-ai.ts` is not unit tested: it wraps paid external APIs. Its pure parts (`providers`, `isProvider`, `keyCheckMessage`, prompt and parsing) are tested. Task 11 covers it live.

- [ ] **Step 1: Write the failing tests**

Append to `test/ai.test.ts`:

```ts
test('providers: fixed models, xAI through its own base URL, safe name check', async () => {
  const { providers, isProvider } = await import('../lib/ai-providers.ts');
  assert.deepEqual(Object.keys(providers).sort(), ['anthropic', 'openai', 'xai']);
  assert.equal(providers.anthropic.model, 'claude-opus-5-5');
  assert.equal(providers.openai.model, 'gpt-6.3-astra');
  assert.equal(providers.xai.model, 'grok-4.7');
  assert.equal(providers.xai.baseURL, 'https://api.x.ai/v1');
  assert.equal(providers.openai.baseURL, undefined);
  assert.equal(isProvider('openai'), true);
  assert.equal(isProvider('gemini'), false);
  assert.equal(isProvider('toString'), false);
  assert.equal(isProvider('__proto__'), false);
});

test('keyCheckMessage names the provider and never echoes a key', async () => {
  const { keyCheckMessage } = await import('../lib/ai-providers.ts');
  assert.match(keyCheckMessage('ok', 'openai'), /OpenAI \(ChatGPT\) key saved/);
  assert.match(keyCheckMessage('bad_key', 'xai'), /xAI \(Grok\) did not accept that key/);
  assert.match(keyCheckMessage('no_model', 'anthropic'), /claude-opus-5-5/);
  assert.match(keyCheckMessage('unreachable', 'openai'), /couldn't reach OpenAI/i);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 2 new tests fail with `Cannot find module '.../lib/ai-providers.ts'`.

- [ ] **Step 3: Write `lib/ai-providers.ts`**

```ts
export type Provider = 'anthropic' | 'openai' | 'xai';
export type KeyCheck = 'ok' | 'bad_key' | 'no_model' | 'unreachable';

export const providers: Record<Provider, { label: string; model: string; baseURL?: string }> = {
  anthropic: { label: 'Anthropic (Claude)', model: 'claude-opus-5-5' },
  openai: { label: 'OpenAI (ChatGPT)', model: 'gpt-6.3-astra' },
  xai: { label: 'xAI (Grok)', model: 'grok-4.7', baseURL: 'https://api.x.ai/v1' },
};

export const isProvider = (value: string): value is Provider => Object.hasOwn(providers, value);

export function keyCheckMessage(result: KeyCheck, provider: Provider) {
  const { label, model } = providers[provider];
  switch (result) {
    case 'ok': return `${label} key saved.`;
    case 'bad_key': return `${label} did not accept that key. Check it and try again.`;
    case 'no_model': return `That key works, but ${model} isn't available to it. Check the account's model access.`;
    default: return `Couldn't reach ${label.split(' (')[0]} to check the key. Try again shortly.`;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test`
Expected: all pass.

- [ ] **Step 5: Install the OpenAI SDK**

Run: `npm install openai`
Expected: `"openai"` added under `dependencies` in `package.json`.

- [ ] **Step 6: Replace `lib/suggest-claude.ts` with `lib/suggest-ai.ts`**

Run: `mv lib/suggest-claude.ts lib/suggest-ai.ts`, then make its whole content:

```ts
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { providers } from './ai-providers.ts';
import type { KeyCheck, Provider } from './ai-providers.ts';
import { parseSuggestions, suggestionPrompt } from './suggest.ts';
import type { Profile, Suggestion } from './suggest.ts';

export type Credential = { provider: Provider; apiKey: string };

// Under the route's 120 second maxDuration.
const DEADLINE_MS = 100_000;

function read(text: string) {
  const parsed = parseSuggestions(text);
  if (!parsed) throw new Error('Suggestions reply was unreadable');
  return parsed;
}

async function fromAnthropic(profile: Profile, apiKey: string) {
  const client = new Anthropic({ apiKey, maxRetries: 0 });
  const deadline = Date.now() + DEADLINE_MS;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: suggestionPrompt(profile) }];
  // pause_turn means the server-side search loop stopped early; resend to resume.
  for (let turn = 0; turn < 3; turn++) {
    const response = await client.beta.messages.create({
      model: providers.anthropic.model,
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
    return read(response.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''));
  }
  throw new Error('Suggestions search did not finish');
}

// OpenAI and xAI share the Responses API shape; xAI only changes the base URL.
async function fromResponses(profile: Profile, provider: 'openai' | 'xai', apiKey: string) {
  const { model, baseURL } = providers[provider];
  const client = new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: DEADLINE_MS });
  const response = await client.responses.create({ model, tools: [{ type: 'web_search' }], input: suggestionPrompt(profile) });
  return read(response.output_text);
}

export function fetchSuggestions(profile: Profile, { provider, apiKey }: Credential): Promise<Suggestion[]> {
  return provider === 'anthropic' ? fromAnthropic(profile, apiKey) : fromResponses(profile, provider, apiKey);
}

// Retrieving the fixed model is free and checks both the key and model access.
export async function checkKey(provider: Provider, apiKey: string): Promise<KeyCheck> {
  const { model, baseURL } = providers[provider];
  try {
    if (provider === 'anthropic') await new Anthropic({ apiKey, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
    else await new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
    return 'ok';
  } catch (error) {
    const status = (error as { status?: number }).status;
    return status === 401 || status === 403 ? 'bad_key' : status === 404 ? 'no_model' : 'unreachable';
  }
}
```

- [ ] **Step 7: Type check**

Run: `npm run check`
Expected: errors only in `lib/suggest.ts` where it still imports `./suggest-claude.ts` and calls `fetchSuggestions(profile)` with one argument (Task 10 fixes those). No errors in `lib/suggest-ai.ts` or `lib/ai-providers.ts`.
If `tsc` rejects `type: 'web_search'` or `output_text`, the installed `openai` is too old: run `npm install openai@latest` and check again. Do not cast around the error.

- [ ] **Step 8: Propose commit message (do not commit)**

```
feat(AI): call Anthropic, OpenAI or xAI for suggestions

Each provider has a fixed model with web search. OpenAI and xAI share
the Responses API code through the openai SDK. checkKey retrieves the
model to validate a key for free.
```

---

### Task 10: `/ai` page, panel wiring, privacy

**Files:**
- Create: `lib/ai-settings.ts`
- Modify: `lib/suggest.ts`, `lib/views.ts`, `app/[[...path]]/route.ts`, `test/suggest.test.ts`
- Test: `test/suggest.test.ts`, `test/ai.test.ts`

**Interfaces:**
- Consumes: Task 7 (`encryptKey`, `decryptKey`, `keyHint`, `aiKeysConfigured`), Task 8 (table), Task 9 (`providers`, `isProvider`, `keyCheckMessage`, `checkKey`, `fetchSuggestions`, `Credential`).
- Produces:
  - `lib/ai-settings.ts`: `type StoredCredential = { provider: Provider; key_ciphertext: string; key_hint: string }`; `userCredential(db: Database, userId: string): Promise<StoredCredential | null>`; `aiGet(db: Database, member: Member, url: URL): Promise<Response>`; `aiPost(db: Database, member: Member, action: string, form: FormData): Promise<Response>`.
  - `lib/views.ts`: `aiSettings(current: { provider: Provider; key_hint: string } | null, ready: boolean, message?: string): string`. `SuggestionsView` gains `needsKey: boolean`.
  - Routes: `GET /ai`, `POST /ai/save` (form `provider`, `api_key`), `POST /ai/remove`.

`aiGet`, `aiPost` and the panel wiring in `suggest.ts` have no unit tests: they need Supabase and provider APIs, and the suite has no fake for either. The views they render are tested.

- [ ] **Step 1: Write the failing view tests**

In `test/suggest.test.ts`, add `needsKey: false` to every object passed to `suggestionsPanel` (the `base` object and the two literal objects). Then append:

```ts
test('suggestionsPanel points editors without a key to the AI provider page', async () => {
  const { suggestionsPanel } = await import('../lib/views.ts');
  const html = suggestionsPanel({ categoryId: 'c1', editable: true, enabled: false, needsKey: true, suggestions: null, note: '' });
  assert.ok(html.includes('href="/ai"'));
  assert.ok(!html.includes('data-hx-post="/c/c1/suggestions"'));
  assert.equal(suggestionsPanel({ categoryId: 'c1', editable: false, enabled: false, needsKey: true, suggestions: null, note: '' }), '');
});
```

Append to `test/ai.test.ts`:

```ts
test('aiSettings shows the provider and hint, never a key field value', async () => {
  const { aiSettings } = await import('../lib/views.ts');
  const empty = aiSettings(null, true);
  assert.ok(empty.includes('name="provider"') && empty.includes('name="api_key"') && empty.includes('type="password"'));
  assert.ok(empty.includes('action="/ai/save"') && !empty.includes('action="/ai/remove"'));
  const saved = aiSettings({ provider: 'xai', key_hint: '<b>9' }, true, 'xAI (Grok) key saved.');
  assert.ok(saved.includes('xAI (Grok) key ending &lt;b&gt;9'));
  assert.ok(saved.includes('action="/ai/remove"'));
  assert.ok(saved.includes('xAI (Grok) key saved.'));
  assert.ok(!/name="api_key"[^>]*value="[^"]/.test(saved));
  assert.ok(aiSettings(null, false).includes('not set up'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the new and updated tests fail (`aiSettings is not a function`; the panel hint test finds no `href="/ai"`).

- [ ] **Step 3: Views**

In `lib/views.ts`:

Add to the type imports at the top:

```ts
import { providers } from './ai-providers.ts';
import type { Provider } from './ai-providers.ts';
```

(`providers` is a runtime import; `lib/ai-providers.ts` imports nothing, so there is no cycle.)

In `page()`, add the nav link after `<a href="/mfa">Two-factor</a>`:

```ts
<a href="/ai">AI provider</a>
```

Change `SuggestionsView` and the start of `suggestionsPanel`:

```ts
export type SuggestionsView = { categoryId: string; editable: boolean; enabled: boolean; needsKey: boolean; suggestions: Suggestion[] | null; note: string };

export function suggestionsPanel(v: SuggestionsView) {
  const canRun = v.editable && v.enabled;
  const hint = v.editable && v.needsKey ? '<p>Add your AI provider key in <a href="/ai">Settings</a> to get suggestions.</p>' : '';
  if (!v.suggestions && !canRun && !hint) return '';
```

and in its final `return`, put `${hint}` right after `${v.note ? notice(v.note) : ''}`.

Add after `suggestionsPanel`:

```ts
export function aiSettings(current: { provider: Provider; key_hint: string } | null, ready: boolean, message?: string) {
  const options = (Object.keys(providers) as Provider[]).map((p) =>
    `<option value="${p}"${current?.provider === p ? ' selected' : ''}>${e(providers[p].label)}</option>`).join('');
  const body = !ready ? '<p>AI suggestions are not set up on this site yet.</p>' : `
    ${current ? `<p>Using ${e(providers[current.provider].label)} key ending ${e(current.key_hint)}.</p>
    <form method="post" action="/ai/remove"><button class="button secondary">Remove key</button></form>` : '<p>No key saved.</p>'}
    <form method="post" action="/ai/save">
      <label>Provider <select name="provider">${options}</select></label>
      <label>API key <input type="password" name="api_key" autocomplete="off" maxlength="500" required></label>
      <button class="button">${current ? 'Replace key' : 'Save key'}</button>
    </form>`;
  return `<div class="page-heading"><h1>AI provider</h1></div>${message ? notice(message) : ''}
  <p>Suggest similar uses your own AI account. Your key is stored encrypted and is never shown again.</p>${body}`;
}
```

In `privacyPage`, replace the Anthropic `<li>` (the three lines starting `<li><strong>Anthropic</strong> receives`) with:

```ts
  <li><strong>The AI provider a member chooses</strong> (Anthropic, OpenAI or xAI) receives, through that member's own API key, the titles
  of held and wishlist items in a category, the text and choice field values and tags of held items, and names dismissed as suggestions,
  only when they click Suggest similar. Prices and dates are not sent. Members' API keys are stored encrypted.</li>
```

- [ ] **Step 4: Run view tests to verify they pass**

Run: `npm test`
Expected: all view tests pass. (`npm run check` still fails in `lib/suggest.ts` until Step 6.)

- [ ] **Step 5: Write `lib/ai-settings.ts`**

```ts
import { aiKeysConfigured, encryptKey, keyHint } from './ai-keys.ts';
import { isProvider, keyCheckMessage } from './ai-providers.ts';
import type { Provider } from './ai-providers.ts';
import { ensure, html, redirect } from './http.ts';
import type { Database } from './http.ts';
import { InputError, value } from './model.ts';
import type { Member } from './model.ts';
import { aiSettings, page } from './views.ts';

export type StoredCredential = { provider: Provider; key_ciphertext: string; key_hint: string };

export async function userCredential(db: Database, userId: string) {
  return ensure(await db.from('ai_credentials').select('provider, key_ciphertext, key_hint')
    .eq('user_id', userId).maybeSingle()) as StoredCredential | null;
}

const back = (message: string) => redirect(`/ai?${new URLSearchParams({ message })}`);

// GET /ai
export async function aiGet(db: Database, member: Member, url: URL) {
  const current = await userCredential(db, member.user_id);
  return html(page('AI provider', aiSettings(current, aiKeysConfigured(), url.searchParams.get('message')?.slice(0, 240)), member, true));
}

// POST /ai/save, /ai/remove
export async function aiPost(db: Database, member: Member, action: string, form: FormData) {
  if (action === 'remove') {
    ensure(await db.from('ai_credentials').delete().eq('user_id', member.user_id));
    return back('Key removed.');
  }
  if (action !== 'save') return back('That action is unavailable.');
  if (!aiKeysConfigured()) return back('AI suggestions are not set up on this site yet.');
  const provider = value(form, 'provider', 20);
  if (!isProvider(provider)) throw new InputError('Choose a provider.');
  const apiKey = value(form, 'api_key', 500);
  if (!apiKey) throw new InputError('Paste an API key.');
  const { checkKey } = await import('./suggest-ai.ts');
  const result = await checkKey(provider, apiKey);
  if (result !== 'ok') return back(keyCheckMessage(result, provider));
  ensure(await db.from('ai_credentials').upsert({
    provider, key_ciphertext: encryptKey(apiKey, member.user_id), key_hint: keyHint(apiKey), updated_at: new Date().toISOString(),
  }, { onConflict: 'user_id' }));
  return back(keyCheckMessage('ok', provider));
}
```

- [ ] **Step 6: Wire the panel to the member's credential**

In `lib/suggest.ts`:

Add imports:

```ts
import { aiKeysConfigured, decryptKey } from './ai-keys.ts';
import { userCredential } from './ai-settings.ts';
```

Delete the line `const configured = () => !!process.env.ANTHROPIC_API_KEY;`.

Replace `suggestionsPanelFor` with:

```ts
// ponytail: loads the profile on each category view once a cache exists or an editor can run; cache held counts if list pages slow down.
export async function suggestionsPanelFor(db: Database, member: Member, categoryId: string, note = '') {
  const editable = canEdit(member, categoryId);
  const [cached, credential] = await Promise.all([
    cachedSuggestions(db, categoryId),
    editable && aiKeysConfigured() ? userCredential(db, member.user_id) : Promise.resolve(null),
  ]);
  const needsKey = editable && aiKeysConfigured() && !credential;
  if (!cached && !credential && !needsKey) return '';
  const { profile } = await loadProfile(db, categoryId);
  return suggestionsPanel({ categoryId, editable, enabled: !!credential && profile.held.length >= MIN_HELD, needsKey,
    suggestions: cached ? filterSuggestions(cached.suggestions, profile) : null, note });
}
```

Change `runSuggestions` to take the member and use their credential. Its first lines become:

```ts
async function runSuggestions(db: Database, member: Member, categoryId: string) {
  const stored = aiKeysConfigured() ? await userCredential(db, member.user_id) : null;
  if (!stored) throw new HttpError(400, 'Add your AI provider key in Settings first.');
  const [{ profile, hash }, cached] = await Promise.all([loadProfile(db, categoryId), cachedSuggestions(db, categoryId)]);
```

(The rest stays, except inside the `try`:)

```ts
    const { fetchSuggestions } = await import('./suggest-ai.ts');
    const credential = { provider: stored.provider, apiKey: decryptKey(stored.key_ciphertext, member.user_id) };
    found = filterSuggestions(await fetchSuggestions(profile, credential), profile).slice(0, 5);
```

In `suggestionsPost`, change `note = await runSuggestions(db, categoryId);` to `note = await runSuggestions(db, member, categoryId);`.

A decrypt failure (eg: the server secret was rotated) lands in the existing `catch`, which logs it, releases the claim and shows "Couldn't get suggestions." Make sure no log line includes the key: `console.error(error)` logs the error object only, and the key is never part of an error message.

- [ ] **Step 7: Routes**

In `app/[[...path]]/route.ts`, add:

```ts
import { aiGet, aiPost } from '../../lib/ai-settings.ts';
```

In `GET`, after the `section === 'sharing'` line:

```ts
    if (section === 'ai' && !p1) return await aiGet(db, member, url);
```

In `POST`, after the `section === 'sharing'` line:

```ts
    if (section === 'ai' && p1 && !p2) return await aiPost(db, member, p1, form);
```

- [ ] **Step 8: Run all checks**

Run: `npm test && npm run check && npm run build`
Expected: all tests pass, `tsc` clean, build succeeds. Run `grep -rn "ANTHROPIC_API_KEY\|suggest-claude" lib app test`: expect no matches.

- [ ] **Step 9: Propose commit message (do not commit)**

```
feat(AI): let each member bring their own AI key

New AI provider page under Settings saves an encrypted Anthropic,
OpenAI or xAI key after checking it. Suggest similar runs on the
clicker's key; editors without one see a link to add it. Drops the
site-wide ANTHROPIC_API_KEY.
```

---

### Task 11: Live verification (replaces the old Task 6)

Costs a few cents on the user's own key. Ask the user before Step 3.

- [ ] **Step 1: Secret**

The user generates the server secret and puts it in `.env.local` themselves:
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` then `AI_KEYS_SECRET=<value>`. Never paste it or any API key into chat. Run `npm run dev`.

- [ ] **Step 2: Save a key**

Sign in as the owner, open Settings > AI provider, choose a provider, paste a key, save.
Expected: "<label> key saved." and "key ending xxxx". A wrong key shows "did not accept that key". If a provider reports "isn't available" for its fixed model, the model id in `lib/ai-providers.ts` is wrong: tell the user, and fix it with a failing test first.

- [ ] **Step 3: Panel run (ask the user first)**

Open a category with 3 or more owned items and click "Suggest similar". Expected: up to 5 cards within 100 seconds, each with a working source link. Note the time. If possible, repeat with a second provider's key.

- [ ] **Step 4: Actions and access**

Add to wishlist, Not interested, and an immediate Refresh ("updated in the last few minutes"). As an editor with no key: the panel shows the `/ai` hint and no button. As a viewer: cards show with no buttons.

- [ ] **Step 5: Final checks and commit message**

Run: `supabase test db && npm test && npm run check && npm run build` (7 of 7 database suites). Run `git status` and propose one commit message for everything uncommitted.

Deploy notes for the user: set `AI_KEYS_SECRET` as a Vercel secret. Losing or changing it makes saved keys unreadable, so members would need to save their keys again. `ANTHROPIC_API_KEY` is no longer used.
