# Similar item suggestions

Dec 28, 2026

Once a category holds a few items, suggest lesser-known makers, artists or models similar to what the collector already owns, and let them save a suggestion to the wishlist. Two parts: MCP additions for Claude clients, then an in-app panel that calls the Claude API.

## Part 1: MCP additions

All in `lib/mcp/tools.ts`, following the existing `schemas` / `tools` / `definitions` pattern.

### `collection_profile(category_id)`

Read-only. Returns one compact payload so Claude needs a single call instead of one `get_item` per item:

- `category`: name.
- `held`: items with status `owned`, `in_service` or `loaned`. Each has title, display field values (via `displayFieldValue`) and tag names.
- `wishlist`: titles of items with status `wishlist`.
- `dismissed`: names from `suggestion_dismissals` for this category.

The profile builder lives in a new `lib/suggest.ts` and is shared with Part 2.

### `add_wishlist_item(category_id, title, note?)`

Write, not idempotent. Inserts an item with `status = 'wishlist'` in the category. If `note` is given (at most 12,000 characters, markdown), it becomes the item's first journal entry. Returns the item id and link. Edit access is enforced by existing RLS; a 42501 maps to the existing "You don't have edit access" message.

The insert helper lives in `lib/suggest.ts` and is shared with Part 2.

### MCP prompt `suggest_similar(category_id)`

Registered with `server.registerPrompt` (present in `@modelcontextprotocol/server`) alongside the tools. Text tells Claude to:

1. Call `collection_profile`.
2. Suggest about 5 lesser-known names similar in style, era or maker to the held items, skipping anything held, wishlisted or dismissed.
3. Give a one-line reason and a source link for each.
4. Offer to save chosen ones with `add_wishlist_item`, putting the reason and link in `note`.

## Part 2: in-app suggestions panel

### Where and who

- Category page, below the item list.
- The "Suggest similar" button shows when the category has 3 or more held items, the user is an editor or the owner of the category, and `ANTHROPIC_API_KEY` is set.
- Viewers see the cached suggestions, if any, but no button.

### Request flow

1. Button posts via htmx to a suggest route for the category.
2. Server builds the profile and computes `items_hash`: SHA-256 of the sorted ids of held and wishlist items.
3. If `category_suggestions` has a row for the category with the same hash, return it. No API call.
4. Rate check: if the category's last run is under 10 minutes old, return the cached row with a "try again in a few minutes" note.
5. Otherwise call Claude:
   - Model `claude-opus-5-5`, via `@anthropic-ai/sdk`.
   - Tool `web_search_20260318`, `max_uses: 5`.
   - Structured output: `{ suggestions: [{ name, reason, source_url }] }`.
   - Prompt carries the profile and the exclusion list (held titles, wishlist, dismissed).
6. Filter the result: drop entries without an http(s) `source_url`, and drop names matching held, wishlist or dismissed (case-insensitive, trimmed).
7. Upsert into `category_suggestions` and render the cards.

"Refresh" posts the same route with a force flag that skips step 3 but not step 4.

The Claude call sits behind one function (`fetchSuggestions(profile, exclusions)`) so tests pass a stub.

### Cards

Each shows name, reason and source link, with two htmx buttons:

- **Add to wishlist**: calls the shared insert from Part 1 with the reason and link as the note, then swaps the card to "Added".
- **Not interested**: inserts a dismissal and removes the card.

### Data

Two new tables in one migration:

- `category_suggestions (category_id uuid primary key references categories on delete cascade, items_hash text not null, suggestions jsonb not null, created_at timestamptz not null default now())`
  - Select: anyone with access to the category.
  - Insert and update: editors and owner of the category.
- `suggestion_dismissals (id uuid primary key, category_id uuid references categories on delete cascade, name text not null check (length between 1 and 200), dismissed_by uuid not null default auth.uid(), created_at timestamptz not null default now())`, plus a unique index on `(category_id, lower(name))`
  - Select: anyone with access to the category.
  - Insert: editors and owner.

RLS reuses the category access checks the `items` policies already use. Backup and restore are not extended; suggestions are disposable.

### Errors

- No `ANTHROPIC_API_KEY`: button hidden.
- API error, `refusal` stop reason, or unparseable output: show "Couldn't get suggestions. Try again." Nothing is cached, and the rate check does not count the failed run.
- Fewer than 3 held items: button hidden; a direct POST returns 400.

### Config

- Dependency: `@anthropic-ai/sdk`.
- Env: `ANTHROPIC_API_KEY`, set as a Vercel secret.
- The suggest route gets a longer function duration, since web search runs can take 30 to 90 seconds. Check the Next.js 16 docs in `node_modules/next/dist/docs/` for how to set it on the catch-all route.

### Privacy

Add to the privacy page: when someone clicks "Suggest similar", the titles, field values and tags of held and wishlist items in that category are sent to Anthropic to generate suggestions.

## Testing

- Unit (`node --test`):
  - Profile building: held vs wishlist split, display values, tags.
  - `items_hash` is stable across order and changes when an item is added, sold or wishlisted.
  - Result filtering drops missing URLs and held, wishlisted or dismissed names.
  - Suggest flow with a stubbed `fetchSuggestions`: cache hit makes no call, rate limit holds, failure caches nothing.
- Database (`supabase test db`):
  - Viewers can read but not write both new tables.
  - Editors of one category cannot touch another category's rows.
  - `add_wishlist_item` path: viewers get 42501.
- Manual: one live run against a real category to check web search, structured output and timing. Not automated because it costs money and output varies.

## Out of scope

- In-app chat.
- Suggestions across categories.
- Collaborative filtering from other users' collections.
- Images on suggestion cards.

## Revision, Dec 28: each member brings their own AI provider

Replaces the site-wide `ANTHROPIC_API_KEY`. The MCP path is unchanged.

### AI provider page (`/ai`)

Linked as "AI provider" in the Settings menu. A member picks a provider (Anthropic, OpenAI or xAI) and pastes an API key. One key per member; saving again replaces it; Remove deletes it. On save the key is checked with that provider's models endpoint (retrieve the fixed model), which costs nothing and catches a bad key or an unavailable model. Afterward the page shows only "OpenAI key ending 1a2b".

### Storage

Table `ai_credentials (user_id primary key, provider, key_ciphertext, key_hint, updated_at)`. RLS: a member reads and writes only their own row. Keys are encrypted with AES-256-GCM (Node's `node:crypto`), using the server secret `AI_KEYS_SECRET` (32 bytes, base64) and the member's user id as associated data, so a ciphertext can't be moved to another row. Backups don't include this table.

### Providers

One fixed model per provider, with web search:

- Anthropic: `claude-opus-5-5`, `web_search_20260318`, server-side refusal fallback.
- OpenAI: Responses API with `tools: [{ type: 'web_search' }]`, reply from `output_text`.
- xAI: the same Responses API code through the `openai` SDK with `baseURL: 'https://api.x.ai/v1'`, model `grok-4.7`.

### Panel

The button shows for editors who have a saved key (and 3 or more held items). Editors without a key see a line pointing to `/ai`. A run uses the clicker's key and provider. The cache stays per category, and the 10-minute claim is unchanged.

### Privacy

The Anthropic line becomes: collection details go to the AI provider a member chooses (Anthropic, OpenAI or xAI), using that member's own key, only when they click Suggest similar. API keys are stored encrypted.
