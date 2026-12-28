# Add owned watches and photos from a chat

## Goal

From a Claude chat, an editor can say "I just bought a Tudor Black Bay 58, paid $3,900 on Dec 20" and the Zeit Safe connector records the watch with its details. Photos get on the watch either through a link to the watch's page or by importing images that are already online.

## Constraint

A photo attached in a Claude chat is visible to Claude but can't be passed to a connector tool as a file. So photos take one of two routes:

- **Your own photos:** the tool returns the watch's page link, pointing at its photo section. The member opens it (eg: on their phone, already signed in) and uses the existing uploader. No new token or upload flow.
- **Photos already online:** Claude passes image URLs and the server downloads them.

## Tool: `add_owned_item`

Input:

- `category_id` (uuid)
- `title` (text, max 160)
- `status`: `owned` (default), `in_service` or `loaned`
- `fields` (optional, max 50): `{ field: string (label, max 100), value: string (max 10000), currency?: string (3 letters) }`
- `tags` (optional): same shape and limits as `add_item_tags`
- `note` (optional, max `MAX_ENTRY`): saved as a journal entry on the item

Behavior:

- Requires `canEdit(member, category_id)`, else `ToolError`.
- Loads the category's fields. Each `fields` entry matches a field by label, case-insensitively and trimmed. A boolean field takes `value` `true`/`false`.
- Builds a `FormData` with the field ids and runs the existing `itemFromForm` (which runs `fieldValueFromForm`), so validation, required fields and select options match the web form exactly.
- An unknown label returns a `ToolError` listing the category's field labels (with options for select fields). An `InputError` from validation becomes a `ToolError` with the same message. Duplicate labels are an error.
- Inserts the item with its status, then its value rows, the same way `itemPost` does. Tags and the note reuse the existing helpers.
- Returns `{ item_id, status, link, photos_link }`. `photos_link` is `${origin}/c/${category}/${item}#photos`.

## Tool: `add_item_photos_from_urls`

Input: `item_id` (uuid), `urls` (1 to 5 strings, max 2000 each).

Behavior:

- Requires `canEdit` on the item's category.
- For each URL, in order:
  - `https:` only, default port only, no credentials in the URL.
  - Resolve the hostname. Every resolved address must be public: no loopback, private, link-local, CGNAT, multicast, unspecified or reserved ranges, v4 or v6 (including v4-mapped v6). Use `node:https` with a custom `lookup` that does the check, so the connection goes to the address that was checked and DNS cannot change in between.
  - A redirect response is not followed; it is skipped with a reason.
  - 10 second timeout, 20 MB cap enforced while streaming.
  - Type from the first bytes (jpeg, png, webp, avif, gif). Anything else is skipped.
  - Upload to `watch-photos` at `{item_id}/{uuid}.{ext}` and insert an `item_photos` row (`filename` from the URL's last path segment, else `photo.{ext}`, `thumb_path` null).
- Returns one result per URL: `{ url, saved: true, photo_id }` or `{ url, saved: false, reason }`. One bad URL doesn't stop the others.

## Database: let connector sign-ins insert items and photos

Connector (OAuth) sessions are blocked by restrictive `oauth_no_insert` policies from `20261227050000_mcp_journal.sql`. Today that also breaks the shipped `add_wishlist_item` tool, which inserts into `items`.

A new migration:

- Drops `oauth_no_insert` on `public.items`, `public.item_values` and `public.item_photos`. The normal permissive policies still apply, so a connector can only insert where the member can edit.
- Replaces `oauth_no_object_insert` on `storage.objects` with one that allows connector inserts only into the `watch-photos` bucket: `with check ((select auth.jwt() ->> 'client_id') is null or bucket_id = 'watch-photos')`. The existing folder check on `watch-photos` still limits uploads to items the member can edit.
- Keeps every `oauth_no_update` and `oauth_no_delete`, and every other insert block (categories, fields, members, sharing, blog, valuations, service, wear).

A pgTAP test signs in with a `client_id` claim and checks: an editor's connector session can insert an item, its values, a photo row and a `watch-photos` object; it still can't update or delete them, can't insert into another bucket, and can't insert into a category it can only view.

## Photo formats

The `watch-photos` bucket accepts jpeg, png, webp, avif and gif only. URL import skips anything else, including HEIC, with the reason "HEIC and other formats aren't supported; use the photos link." Whether the web uploader converts iPhone HEIC photos is not covered here.

## Other changes

- `lib/views.ts`: the item page photo section gets `id="photos"`.
- Connector instructions: to add a watch the member owns, use `add_owned_item`; for their own photos, give them `photos_link`; use URL import only for photos already online.
- Privacy page: connected apps can add items and photos, besides wishlist items, journal entries, tags and links.

## Testing

- Unit tests, pure:
  - label matching and `FormData` building, including case, money with currency, booleans, duplicates
  - the unknown-label error text
  - URL checks: http, odd port, credentials, IP literals in private ranges, v4-mapped v6
  - address classification (public vs private), v4 and v6
  - image type from first bytes
  - the two input schemas
- Not unit tested (network and database, no fakes in the suite): the fetch, the storage upload and the inserts. Covered by a live check from a Claude chat after deploy.

## Out of scope

- Editing an existing watch from chat.
- Server-made thumbnails.
- Sending a chat-attached photo directly.
