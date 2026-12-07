# Multi-category collection (jewelry) design

## Summary

Generalize the app from a watches-only collection to a multi-category collection. The owner manages categories (Watches, Rings, Bracelets, Necklaces, Earrings, and any added later), each with an uploaded icon and an owner-defined set of fields. Items belong to a category and carry values for that category's fields. Sharing becomes per-category: each invited person gets an independent role (Editor, Viewer, or None) per category. The existing watches migrate into a Watches category.

## Goals

- Owner-managed categories with an uploaded icon and owner-defined fields.
- A signed-in landing page that is a category chooser.
- Items with per-category dynamic fields (scalar types).
- Per-category role per shared person (Editor/Viewer/None), set on invite and editable later.
- Migrate existing watches, photos, journals, and blog links into the generic model with no data loss.

## Non-goals

- Repeatable/nested fields (multiple structured stones). Stones are plain text fields.
- Category-scoped sub-admins. One global owner only.
- Public exposure of categories or icons. The collection stays private; only the owner-curated public blog is public.

## Data model

New and changed tables (all in `public`, RLS enabled).

### categories
- `id uuid pk default gen_random_uuid()`
- `name text not null unique`
- `icon_path text` (object key in the `category-icons` bucket, nullable)
- `position int not null default 0` (display order)
- `created_at timestamptz not null default now()`

### category_fields
- `id uuid pk default gen_random_uuid()`
- `category_id uuid not null references categories(id) on delete cascade`
- `label text not null`
- `field_type text not null check (field_type in ('text','number','date','money','boolean','select'))`
- `options text[]` (for `select`; null otherwise)
- `position int not null default 0`
- `required boolean not null default false`
- index on `(category_id, position)`

### items
- `id uuid pk default gen_random_uuid()`
- `category_id uuid not null references categories(id) on delete cascade`
- `title text not null` (shown in lists/cards; for migrated watches = `"manufacturer model"`)
- `created_at timestamptz not null default now()`
- index on `(category_id, created_at)`

### item_values
- `item_id uuid not null references items(id) on delete cascade`
- `field_id uuid not null references category_fields(id) on delete cascade`
- `value_text text`, `value_number numeric`, `value_date date`, `value_bool boolean`, `value_currency text`
- primary key `(item_id, field_id)`
- Only the column matching the field's `field_type` is populated. `money` uses `value_number` + `value_currency`.
- Deleting a field cascades and removes its values.

### item_photos (replaces watch_photos)
- Same shape as `watch_photos`, with `item_id` in place of `watch_id`.
- Keeps `path unique`, `filename`, `is_cover`, one-cover-per-item unique index.

### journal_entries
- `watch_id` column renamed/replaced by `item_id uuid references items(id) on delete cascade`.

### blog_posts
- `watch_id` replaced by `item_id uuid references items(id) on delete set null`.
- `discord_channel_id` column already unused (utterances migration); leave as-is or drop in this migration.

### members
- `role text` check changes to `('owner','member')`. One owner enforced by the existing partial unique index.

### member_categories
- `user_id uuid not null references auth.users(id) on delete cascade`
- `category_id uuid not null references categories(id) on delete cascade`
- `role text not null check (role in ('editor','viewer'))`
- primary key `(user_id, category_id)`

### collection_invites + invite_categories
- `collection_invites`: `email text pk` (+ `created_at`). The global `role` column is removed.
- `invite_categories`: `email text references collection_invites(email) on delete cascade`, `category_id uuid references categories(id) on delete cascade`, `role text check (role in ('editor','viewer'))`, primary key `(email, category_id)`.

## Access control (RLS)

SECURITY DEFINER helpers in `watch_inventory_private`:
- `is_owner() returns boolean` — caller's `members.role = 'owner'`.
- `category_role(cat uuid) returns text` — `'owner'` if owner, else the caller's `member_categories.role` for `cat`, else null.
- `can_view(cat uuid) returns boolean` — `category_role(cat)` in (owner, editor, viewer).
- `can_edit(cat uuid) returns boolean` — `category_role(cat)` in (owner, editor).

Policies:
- **categories**: SELECT if `is_owner()` or a row exists in `member_categories` for the caller and that category. INSERT/UPDATE/DELETE owner only.
- **category_fields**: SELECT if `can_view(category_id)`. Modify owner only.
- **items**: SELECT if `can_view(category_id)`; INSERT/UPDATE/DELETE if `can_edit(category_id)` (DELETE may stay owner-only for parity with watches_delete — decide in plan; default: editor can delete within granted category, owner always).
- **item_values**: same as items, resolved through the parent item's category (helper that looks up the item's category).
- **item_photos**: SELECT if viewer+ on the item's category; INSERT/UPDATE/DELETE if editor+ .
- **journal_entries**: SELECT if viewer+ on the item's category; INSERT if editor+ and author matches the caller (as today).
- **blog_posts**: owner only (unchanged). Public reads go through `published_blog_posts`.
- **member_categories / collection_invites / invite_categories**: owner only.
- **storage**: `item-photos` bucket mirrors item_photos access; `category-icons` bucket readable if the caller can view the category, writable owner only.

Invite claim (`claim_collection_invite`) becomes: verify the caller's confirmed email, upsert a `members` row with role `member`, copy `invite_categories` rows into `member_categories`, delete the invite and its category rows. Returns whether the caller now has any access. The owner bootstrap (`members.role='owner'`) is unchanged.

## UI and routing

- `/` signed in: category chooser. Grid of cards, each the category icon + name, linking to `/c/<category-id>`. Only categories the caller can view. Owner also sees a "Manage categories" link and an add-category affordance.
- `/c/<category-id>`: items in the category. Gallery + sortable table generated from the category's fields (the current watch view, generalized). "Add item" for owner/editor on that category.
- Item detail (`/c/<category-id>/<item-id>` or `/item/<item-id>`): field values, photos, journal — mirrors today's watch detail.
- `/categories` (owner): list/add/edit/delete categories; upload icon; manage each category's fields (add/remove/reorder, set type, required, options).
- Sharing (owner): per-person category×role matrix (Editor/Viewer/None per category) for new invites and existing members; changes to a member update `member_categories`.

Item forms are generated from `category_fields`: input per type (text, number, date, money = number + 3-letter currency, boolean = checkbox, select = dropdown of `options`), with `required` enforced. Validation lives in the model layer, reusing the existing `value()` helper patterns.

## Migration

One new SQL migration under `supabase/migrations/`:
1. Create `categories`, `category_fields`, `items`, `item_values`, `item_photos`, `member_categories`, `invite_categories`; add `item_id` to `journal_entries` and `blog_posts`.
2. Seed categories: Watches, Rings, Bracelets, Necklaces, Earrings (positions 0..4), icons null initially.
3. Seed `category_fields`:
   - Watches: manufacturer(text), model(text), reference(text), serial_number(text), purchase_date(date), purchase_price(money), dial_color(text), case_material(text), movement_type(text), caliber(text), lug_width(number).
   - Rings/Bracelets/Necklaces/Earrings (identical set): size(number), stone_type(text), stone_size(text), manufacturer(text), model(text), reference(text), serial_number(text), purchase_date(date), purchase_price(money).
4. Migrate each `watches` row → `items` (category = Watches, title = `trim(manufacturer || ' ' || model)`) + `item_values` for each non-null column (purchase_price→value_number with currency→value_currency; lug_width→value_number; rest→value_text; purchase_date→value_date).
5. Relink: `watch_photos`→`item_photos` (map watch_id→new item id), `journal_entries.item_id`, `blog_posts.item_id`.
6. Migrate access: keep the owner. For any existing non-owner member, set `members.role='member'` and grant all seeded categories at their prior role via `member_categories`. Convert existing `collection_invites.role` into `invite_categories` for all seeded categories, then drop the `role` column.
7. Drop `watches` and `watch_photos`; drop `blog_posts.watch_id`, `journal_entries.watch_id`, `blog_posts.discord_channel_id`.
8. Rebuild RLS policies, helper functions, grants, and the `published_blog_posts` view for the new shape.
9. Create `category-icons` and `item-photos` storage buckets with policies; migrate existing `watch-photos` objects to `item-photos` (or keep `watch-photos` as the item bucket name to avoid moving objects — decide in plan; default: reuse `watch-photos` bucket as the item photo bucket to avoid object copies, rename conceptually only).

Production currently has zero watch rows, so the data-migration path is low risk there, but the migration must still be correct for local/other stacks with data.

## Config and app layers touched

- `lib/model.ts`: item/field/category types, per-type value parsing + validation, title handling.
- `lib/views.ts`: category chooser, generic item list (gallery + table), generic item form, category management, sharing matrix.
- `lib/blog.ts`: associated item (any category) instead of watch.
- `lib/http.ts` / routing (`app/[[...path]]/route.ts`): new routes `/c/...`, `/categories`, item detail.
- `public/site.js`: any list/table interactions generalized; icon/photo upload reuse.
- Export: ZIP across categories grouped by category.
- `.env.example` / README: no new env vars; README feature description updated.

## Testing

- Model unit tests: field value validation per type (money amount+currency, number, date, select options, required), title derivation, item-value serialization round-trip.
- Access logic: `category_role` resolution (owner, per-category editor/viewer, none).
- `supabase/tests/permissions.test.sql`: extend for per-category grants — a member with Editor on one category and Viewer on another cannot read/write a third.
- Migration sanity: a seeded watch row round-trips to an item with the expected values; photos/journal/blog relink.

## Open decisions deferred to the plan

- Whether editors can delete items (default: yes within granted category) vs owner-only.
- Reuse `watch-photos` bucket for item photos vs create `item-photos` and migrate objects (default: reuse, rename conceptually).
- Exact item-detail URL shape.
