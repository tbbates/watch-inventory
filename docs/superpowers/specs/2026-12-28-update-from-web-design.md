# Update an item from the web

## Goal

An editor clicks "Update from the web" on an item page. Their configured AI
provider searches the web for that exact item, fills blank details and adds
photos. Nothing already set is overwritten.

## Decisions

- Changes apply directly; there is no review step for details.
- Images: 6 or fewer are downloaded straight into the item's photos. More
  than 6 shows a picker with thumbnails; only ticked ones are downloaded.
- Only blank fields fill. The title never changes.
- Uses the signed-in member's saved AI key, like Suggest similar.
- One run per item per 10 minutes.

## Flow

1. `POST /c/<category>/<item>/web-update` (editors only, origin checked like
   every POST).
2. Load the member's credential (`userCredential`, `decryptKey`). Missing key:
   redirect to the item with "Add your AI provider key in Settings first."
   Unreadable key: same message as suggestions.
3. Claim the run with `public.claim_item_web_update(p_item_id)`. Not claimed:
   "This item was updated from the web in the last few minutes. Try again
   shortly."
4. Build the prompt from category name, item title, current values by label,
   and the category's fields (label, type, options). Ask for exact matches
   only, with web search, replying with only:
   `{"values": {"<field label>": "..."}, "images": ["https://..."], "source_url": "https://..."}`.
5. Call the provider with the same request shapes as `lib/suggest-ai.ts`
   (Anthropic beta messages with web search and the pause_turn container
   resume; OpenAI and xAI Responses API with web_search).
6. Parse the reply (`parseWebUpdate`). Unreadable: "Couldn't update from the
   web. Try again." and nothing changes.
7. Validate values (`valuesToFill`): match labels case-insensitively to
   fields; skip fields that already have an `item_values` row (a saved
   boolean counts as set, even when No). Run each remaining value through the
   existing `fieldValueFromForm`, so the rules match the item form exactly;
   an `InputError` drops that value. Prompt formats per type:
   - text: plain text
   - number: digits with up to 4 decimals
   - money: amount and three-letter currency, eg: `12500 USD`, split into
     the amount and `<field>_currency` before validation
   - date: `YYYY-MM-DD`
   - boolean: `yes` or `no`
   - select: one of the listed options; matched case-insensitively and
     stored with the option's own spelling
   Insert the kept rows into `item_values`.
8. Images: keep distinct `https` URLs, at most 20.
   - 0 to 6: download in parallel (`checkImageUrl` then `fetchImage`, then
     `saveToInbox` and `moveInboxPhotos` to the item's photos), capped at the
     route deadline. If the item has no cover, the first saved photo becomes
     the cover.
   - More than 6: details are saved first, then render the picker page.
9. Redirect to the item with a summary, eg: "Filled 4 details, added 3
   photos." or "Nothing new found."

## Picker

`GET` is not needed: the POST renders the picker directly. The page shows
each image as `<img src="<remote url>" referrerpolicy="no-referrer"
loading="lazy">` with a checkbox, and posts the ticked URLs (max 6) to
`POST /c/<category>/<item>/web-update/photos`, which downloads them the same
way as step 8. The remote sites see the viewer's IP; some block hotlinking and
show a broken image.

## Database

Additive migration:

- `public.item_web_updates (item_id uuid primary key references public.items
  on delete cascade, ran_at timestamptz not null default now())`, RLS on,
  grants revoked from `public` and `anon`; select/insert/update for editors
  via `can_edit(item_category(item_id))`.
- `public.claim_item_web_update(p_item_id uuid) returns boolean`, security
  invoker, same pattern as `claim_suggestion_run` with a 10 minute window.
  Execute revoked from `public, anon`, granted to `authenticated`.

## Units

- `lib/web-update.ts`: `webUpdatePrompt`, `parseWebUpdate`, `valuesToFill`,
  `splitImages`, and the two POST handlers.
- `lib/suggest-ai.ts`: generalize the provider call to take a prompt and
  return text (`askWithSearch(credential, prompt)`); suggestions keep working
  through it.
- `lib/views.ts`: button on the item page for editors; picker page.
- Routes in `app/[[...path]]/route.ts`.

## Errors

- AI failure: log provider, error name, status and message (no key, no user
  data); release nothing (the cooldown stands, to cap spend).
- Image download failure: skipped; summary counts only saved photos.
- Field insert failure: 500 with a generic message.

## Testing

- `valuesToFill`: each type, select spelling, already-set fields skipped,
  unknown labels dropped.
- `parseWebUpdate`: valid JSON, JSON inside prose, garbage.
- `splitImages`: dedupe, non-https dropped, 6 vs 7 split, 20 cap.
- Views: button only for editors; picker shows checkboxes and
  `referrerpolicy="no-referrer"`.
- SQL: claim returns true then false within 10 minutes; viewer can't claim.
- Not tested: the live AI call and real downloads (external I/O).
