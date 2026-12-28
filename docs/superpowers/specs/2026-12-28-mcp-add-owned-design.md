# Photo inbox, journal photos and adding owned watches from a chat

## Goal

- From a Claude chat, an editor can say "I just bought a Tudor Black Bay 58, paid $3,900 on Dec 20" and the Zeit Safe connector records the watch with its details.
- Each member has a private photo inbox. Photos land there from the web, from chat (by URL) or from an Android share. From the inbox, a photo moves to an item's photos, a journal entry, an item attachment or (owner only) a blog post image, from the web or from chat.

## Constraints

- A photo attached in a Claude chat is visible to Claude but can't be passed to a connector tool as a file. Chat can import photos by URL, or see and file photos already in the inbox.
- Web Share Target works in Android Chrome. iPhone Safari does not support it as far as we know; iPhone users upload on the Photos page.
- Depends on PR #21 (connector inserts into `items`, `item_values`, `item_photos`, and `watch-photos` objects).

## Photo inbox

Storage: new private bucket `photo-inbox`, 20 MB per file, `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `image/gif`. Paths `{user_id}/{uuid}.{ext}`; thumbnails `{user_id}/{uuid}.thumb.{ext}`.

Table `public.inbox_photos`:

- `id uuid pk`, `user_id uuid not null default auth.uid() references auth.users on delete cascade`, `path text not null unique`, `filename text not null` (1 to 255), `thumb_path text`, `size bigint not null`, `created_at timestamptz not null default now()`.
- Path checks: `path` and `thumb_path` start with `user_id::text || '/'`.
- RLS: select, insert, update (`thumb_path` only) and delete where `user_id = auth.uid()`. Members never see another member's inbox, the owner included.
- Storage policies on `photo-inbox`: select, insert and delete where the first path segment is `auth.uid()`.
- Kept until the member deletes them. No automatic cleanup, no count cap.

Backups and restore: `inbox_photos` and `photo-inbox` are not exported.

## Getting photos in

- **Photos page** (`/photos`, Settings menu "Photos"): multi-file picker. Same two-stage signed upload and browser thumbnail as item photos (`prepare` returns a signed URL for `{user_id}/{uuid}.{ext}`, `complete` checks the object and inserts the row).
- **Android share**: `manifest.webmanifest` gets a `share_target` (`POST /photos/share`, `multipart/form-data`, `files` accepting the five image types). The route requires a signed-in member and checks origin like other posts, uploads each file server side (type by first bytes, 20 MB cap), inserts rows without thumbnails and redirects to `/photos`. When the Photos page shows a photo without a thumbnail, the browser makes one and saves it (`thumb_path` update).
- **Chat by URL**: `import_photos_from_urls` (below) saves into the inbox.

## Moving photos out

Targets:

| Target | Destination | Row written | Who |
| --- | --- | --- | --- |
| Item photos | `watch-photos/{item}/{uuid}.{ext}` (thumb moved too) | `item_photos` | editor of the item's category |
| Journal entry | `attachments/i/{item}/{uuid}` | `attachments` with `item_id`, `entry_id` | editor |
| Item attachment | `attachments/i/{item}/{uuid}` | `attachments` with `item_id` | editor |
| Blog post image | `blog-photos/{post}/{uuid}.{ext}` | `blog_posts.image_path` via `set_blog_image` | owner |

Steps per photo: check access to the target; storage `move` with `destinationBucket`; insert or update the destination row; delete the inbox row and leftover thumbnail. If the row write fails, move the file back and report the error. A blog post's previous image is removed as the current blog upload does. Thumbnails only carry over to item photos; other targets drop them.

The Photos page lists the inbox with checkboxes and a "Move to" form: pick a category, item, optional journal entry or "attachment", or a blog post (owner). Also "Delete selected".

## Connector tools

- `list_inbox_photos` (`limit` 1 to 20, default 10, newest first, `before` cursor): returns text with id, filename, date, size, plus one image content block per photo: the thumbnail, or the original when it is 1 MB or smaller; otherwise no preview.
- `import_photos_from_urls` (`urls` 1 to 5): saves into the inbox. Per URL:
  - `https:` only, default port, no credentials.
  - `node:https` with a custom `lookup` that rejects any address that isn't public (loopback, private, link-local, CGNAT, multicast, unspecified, reserved, v4 and v6 including v4-mapped).
  - Redirects not followed. 10 second timeout. 20 MB cap while streaming.
  - Type from first bytes (jpeg, png, webp, avif, gif). HEIC and others skipped with "HEIC and other formats aren't supported; upload on the Photos page."
  - Returns `{ url, saved, photo_id?, reason? }` per URL.
- `move_inbox_photos` (`photo_ids` 1 to 20, `target`): `target` is one of `{ item_id }`, `{ item_id, entry_id }`, `{ item_id, as: 'attachment' }`, `{ post_id }` (one photo only). Returns per-photo results and links.
- `delete_inbox_photos` (`photo_ids` 1 to 50).
- `add_owned_item`:
  - Input: `category_id`; `title` (max 160); `status` `owned` (default), `in_service` or `loaned`; `fields` (optional, max 50) of `{ field: label (max 100), value: string (max 10000), currency?: 3 letters }`; `tags` (optional, same shape as `add_item_tags`); `note` (optional, max `MAX_ENTRY`, saved as a journal entry).
  - Requires `canEdit`. Labels match case-insensitively and trimmed; booleans take `true`/`false`. Builds a `FormData` and runs `itemFromForm`, so validation matches the web form. Unknown or duplicate labels return a `ToolError` listing the category's labels and select options; `InputError` becomes `ToolError`.
  - Inserts the item and values like `itemPost`; tags and note reuse existing helpers.
  - Returns `{ item_id, status, link, photos_link }`, where `photos_link` is `${origin}/photos`.

Connector instructions: add owned watches with `add_owned_item`; for the member's own photos, point them to the Photos page, then use `list_inbox_photos` and `move_inbox_photos`; use URL import only for photos already online.

## Database rules for connector sign-ins

New migration:

- `inbox_photos`: no `oauth_no_*` policies; own-row RLS is the limit.
- `storage.objects`: replace `oauth_no_object_insert` so connectors may insert into `watch-photos`, `attachments` and `photo-inbox`, plus `blog-photos` when `is_owner()`. Replace `oauth_no_object_delete` so connectors may delete only in `photo-inbox` (a move deletes the source). Updates stay blocked.
- `blog_posts`: `oauth_no_update` stays. A new `public.set_blog_image(p_post uuid, p_path text)` (security definer, `search_path` pinned) sets only `image_path` when `is_owner()` and the path is under `{p_post}/`, and returns the previous path. Both the web upload and the move use it, so a connector token can change a post's image and nothing else.
- `attachments` inserts are already allowed for connectors.
- Every other `oauth_no_update` and `oauth_no_delete` stays.

Storage `move` needs select and delete on the source and insert on the destination; the rules above give exactly that.

## Other changes

- Privacy page: members' inbox photos are private to them; connected apps can add items and photos, file inbox photos, and receive small previews of inbox photos when asked to list them.

## Testing

- pgTAP:
  - inbox: a member sees only their own rows and files, the owner included; path checks.
  - connector sign-ins: insert and delete own inbox photos; insert into `attachments` and `watch-photos` for editable items only; can't delete outside `photo-inbox`; can't update objects; the approved owner can upload to `blog-photos` and call `set_blog_image` but still can't update other `blog_posts` columns; a member can't do either.
- Unit tests, pure:
  - label matching and `FormData` building
  - unknown-label error text
  - URL checks and address classification
  - image type from first bytes
  - move target parsing and destination paths
  - tool schemas
  - Photos page view
- Not unit tested (network, storage and database, no fakes in the suite): fetches, storage moves and inserts. Live check after deploy.

## Out of scope

- Editing an existing watch from chat.
- iPhone share sheet.
- Server-made thumbnails.
- Sending a chat-attached photo directly.
