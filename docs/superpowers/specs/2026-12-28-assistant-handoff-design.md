# Hand AI work to the member's own assistant

## Goal

"Update from the web" and "Suggest similar" stop calling AI provider APIs
with saved keys. Instead they open the member's chosen chat assistant
(Claude, ChatGPT, Grok, Gemini) with a ready prompt. The assistant does the
work through the Zeit Safe connector, billed to the member's own
subscription. Saved AI keys are removed from the app.

## Decisions

- Each member picks one assistant on a new Assistant page. Choices: Claude,
  ChatGPT, Grok, Gemini, Other (copy only). Default: Claude.
- Every AI button is a link that opens the chosen assistant with the prompt
  prefilled, plus a "Copy prompt" button. "Other" shows only Copy prompt.
- Prefill links open the prompt for review; the member presses Enter.
  Nothing is sent automatically.
- A new connector tool `fill_item_fields` fills blank details. It never
  overwrites a set value and never changes the title.
- Suggestions live in the chat. The cached suggestions panel, Refresh and
  dismiss actions go away. Saving a suggestion stays `add_wishlist_item`.
- Database objects for the old features stay in place (migrations must be
  additive). A later migration can drop them once this is live.

## 1. Connector tool `fill_item_fields`

Schema:

```
fill_item_fields({
  item_id: uuid,
  fields: [{ field: string(1..100), value: string(..10000), currency?: string(..3) }] (1..50)
})
```

Behavior:

1. Load the item with `itemRow`; refuse when not visible.
2. Refuse unless `canEdit(member, category_id)`: "You have read-only access
   to this category."
3. Load category fields and current `item_values`.
4. For each entry, match the field by label (trimmed, case-insensitive),
   same as `fieldsForm`. Unknown label: rejected with the list of field
   labels. A label given twice: rejected.
5. Field already has a value: skipped.
6. Otherwise parse with the item form's parser (`fieldValueFromForm`, with
   `required: false`), using the same per-type input shape as `fieldsForm`
   (boolean true/false, money amount plus currency, select must match an
   option). Parse error: rejected with the `InputError` message.
7. Insert all accepted rows in one insert. RLS refusals map through `check`.
8. Return JSON: `{ item_id, link, filled: [label], skipped: [label],
   rejected: [{ field, reason }] }`.

Tool description tells the assistant: blank fields only, use labels as
`get_item` shows them, dates YYYY-MM-DD, money as amount plus currency.

The pure part (match, skip, parse) is a function in `lib/mcp/tools.ts` next
to `fieldsForm`, so it is tested without a database.

## 2. Assistant choice

Table, mirroring `ai_credentials`:

```
public.assistant_preferences (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  assistant text not null check (assistant in ('claude','chatgpt','grok','gemini','other')),
  updated_at timestamptz not null default now()
)
```

RLS on, grants revoked from `public` and `anon`, policy: own row only.
Migration `20261228080000_assistant_preferences.sql`.

Page `GET /assistant` and `POST /assistant` (any signed-in member):

- Radio list of assistants with a short note each.
- Setup note: the chosen assistant needs the Zeit Safe connector added,
  with the connector URL. ChatGPT note: some plans allow read-only custom
  connectors, so filling details and adding photos may not work there.
- Settings links that pointed at `/ai` point at `/assistant`.

Link builder and prompts, one map in `lib/assistants.ts` (pure, no view imports). Page handlers in `lib/assistant-settings.ts`:

| assistant | url |
|-----------|-----|
| claude | `https://claude.ai/new?q=` |
| chatgpt | `https://chatgpt.com/?q=` |
| grok | `https://grok.com/?q=` |
| gemini | `https://gemini.google.com/app?prompt=` |
| other | none |

`assistantLink(assistant, prompt)` returns the URL with the prompt
`encodeURIComponent`-encoded, or null for other. Prompts are kept well
under 14,000 characters; field lists are short by design.

Only Claude documents its prefill link. The others are observed to work
but undocumented; Copy prompt covers a broken link.

## 3. Buttons

Shared view helper renders: `<a class="button" target="_blank"
rel="noopener" href="...">Ask <Assistant></a>` plus `<button
data-copy="...">Copy prompt</button>`. A delegated click handler in
`public/site.js` copies `data-copy` with `navigator.clipboard.writeText`
and shows "Copied".

Edit page, "Update from the web" (editors, existing items only): prompt
names the item id, title, category, the blank fields with formats
(reusing `formats` from `lib/web-update.ts`), and says:

- find this exact item with web search, not a similar one;
- call `fill_item_fields` for details it can confirm;
- show up to 6 photo links and ask before calling `import_photos_from_urls`
  then `move_inbox_photos` to the item's photos.

Category page, "Suggest similar" (editors):
prompt is `suggestPromptText(category)`, which already drives
`collection_profile` and `add_wishlist_item`.

## 4. Removal

Code:

- `lib/ai-keys.ts`, `lib/ai-settings.ts`, `lib/suggest-ai.ts`.
- `lib/web-update.ts`: server flow (`webUpdatePost`, `webUpdatePhotosPost`,
  `parseWebUpdate`, `valuesToFill`, `splitImages`, `addPhotos`). Keep only
  what the prompt builder needs, or move it to `lib/assistants.ts`.
- `lib/suggest.ts`: run, cache, dismiss and panel code. Keep
  `loadProfile`, `addWishlistItem` and anything the connector uses.
- Routes in `app/[[...path]]/route.ts`: `/ai`, `/c/<cat>/suggestions`,
  `/c/<cat>/<item>/web-update` and `/photos`.
- Views: `suggestionsPanel`, `webUpdatePicker`, AI key settings page;
  privacy text about stored keys and sent data.
- Tests: `test/ai.test.ts`, removed parts of `test/suggest.test.ts` and
  `test/web-update.test.ts`.
- `AI_KEYS_SECRET` from `.env.example` and `Setup.md`.
- npm dependencies `@anthropic-ai/sdk` and `openai` if nothing else uses
  them.

Database, unchanged: `ai_credentials`, `category_suggestions`,
`suggestion_dismissals`, `item_web_updates` and their RPCs. Their pgTAP
tests stay until a drop migration.

After deploy, the owner can delete `AI_KEYS_SECRET` from Vercel.

## Testing

Red/green, no mocking frameworks.

- `fill_item_fields` pure function: fills blank, skips set, rejects unknown
  label, duplicate label, bad date, bad boolean, unknown select option,
  money without currency.
- Handler: read-only member refused before touching the database.
- `assistantLink`: each provider's URL, encoding of `&`, `#`, newlines and
  non-ASCII, null for other.
- Prompt builders: item prompt lists only blank fields, names the tools.
- pgTAP: `assistant_preferences` own-row read/write, other member refused,
  anon refused.
- Before PR: `npm run check`, `npm test`, `npm run build`,
  `supabase test db`.
- Live: Claude end to end on an item with blanks; Suggest similar saving
  one wishlist item.

## Risks

- Undocumented prefill links can change; Copy prompt still works.
- Connector use from ChatGPT, Grok and Gemini is unverified, including
  whether their OAuth clients pass the connector's client checks.
- Prefilled prompts are visible and editable by the member before sending;
  item titles in prompts are the member's own data.
