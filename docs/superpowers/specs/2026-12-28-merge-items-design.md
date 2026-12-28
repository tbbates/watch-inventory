# Merge items

Date: 2026-12-28. Status: draft for owner approval.

## Goal

Combine two items that describe the same thing (eg: duplicates from an import) into one, from the item page or
from a Claude chat. The member picks which item to keep and, field by field, which value to keep.

## Decisions (owner)

- Per-field choice for the item's details; everything else moves to the kept item.
- Available on the item page and as a connector tool.

## Rules

- Both items must be in the same category, and the member must be able to edit it. Different categories have
  different fields, so cross-category merges are out of scope.
- The merge is one database transaction: either everything moves and the duplicate is deleted, or nothing changes.
- The kept item keeps its id, so existing links to it keep working. Links to the duplicate stop working.

## What moves

| Data | Rule |
|---|---|
| Title, status | Picked (kept item's by default) |
| Field values (`item_values`) | Picked per field; a field empty on one side takes the other side's value by default |
| Photos (`item_photos`) | All move. Kept item's cover stays the cover; the duplicate's cover flag is cleared |
| Journal entries, journal sources | All move |
| Attachments | All move (item-level and entry-level ones follow their entry) |
| Tags | Union; a tag on both is kept once |
| Valuations, service records, accuracy checks, wear log | All move; a wear day logged on both is kept once |
| Reminder log, blog post link (`blog_posts.item_id`) | Repointed to the kept item |

## Storage

- `watch-photos`: object access follows the `item_photos` row, so repointing rows is enough. Files stay at
  `watch-photos/{duplicate_id}/...`.
- `attachments`: object access is read from the path prefix `i/{item_id}/`, which would point at a deleted item.
  Fix: `attachment_object_category` falls back to the `attachments` row with that path when the prefix item no
  longer exists. Additive `create or replace`; files are not moved.

## Database

- New `public.merge_items(p_keep uuid, p_drop uuid, p_picks jsonb)`: `security definer`, `search_path = ''`.
  Checks both items exist, are different, share a category, and `can_edit` that category for the caller.
  `p_picks` holds `title`, `status` and `{field_id: 'keep' | 'drop'}`. Moves everything above, deletes the
  duplicate, returns the kept item id. Execute revoked from `public` and `anon`.
- Connector sign-ins can run it (connectors can't delete items directly; the definer function is the narrow
  path, as with `set_blog_image`). Owner rights still require an approved client.
- pgTAP: editor merges; viewer and other-category refused; cross-category refused; same item refused; tags and wear
  de-duplicated; attachment object stays readable after the merge; connector token with `client_id` can merge in
  a category it can edit.

## Web

- Item page, editors only: "Merge with another item" opens `/c/{cat}/{item}/merge`. Pick the other item (search
  by title within the category). The next screen shows both items side by side with a radio per differing field
  (title, status, each field), counts of photos, journal entries and attachments that will move, and which one
  is kept. Confirm runs the merge and redirects to the kept item with a notice.
- No new CSS: reuses the form, specs and button styles.

## Chat

- `merge_items` tool: `keep_item_id`, `drop_item_id`, optional `fields` (`{field_id: 'keep' | 'drop'}`, plus
  `title` and `status`). Without `fields`, the kept item's values win and empty fields are filled from the other.
  Destructive annotation. Instructions tell Claude to show both items with `get_item` and get a go-ahead first.

## Out of scope

- Finding duplicates automatically.
- Undo. The confirm screen says the duplicate is deleted.
- Moving storage files into the kept item's folder.
