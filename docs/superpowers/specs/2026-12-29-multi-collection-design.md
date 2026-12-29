# Multi-collection

Date: 2026-12-29. Status: draft for owner approval.

## Goal

Every account owns its own collection. People share categories of their collection with others, and what is
shared with you appears under a Shared with me menu. A site-wide Owner permission lets trusted accounts list,
disable and remove accounts without seeing anyone's collection.

## Decisions (owner)

- Sign-up stays invite-only. Any user can invite any email; an invite also lets a new person sign up, and every
  new account starts with an empty collection.
- Sharing stays per category, with the existing roles: Viewer, Auditor, Editor.
- A collection is the set of categories an account owns. No separate collections table.
- Site Owner is a separate permission. Only Owners grant or remove it. Owners see every account (email, created,
  last sign-in, disabled) but not collections or items, and can disable or remove accounts.
- The public blog stays with site Owners.
- Two-factor is required for site Owners only.

## Out of scope

- More than one collection per account, or co-owned collections.
- Open sign-up, storage quotas, abuse limits.
- A blog per user.
- Owners browsing other people's collections without a share.

## Accounts and roles

- Every signed-in account has a `members` row. `members.role` is the site role: `owner` or `member`. The
  single-owner unique index (`members_single_owner`) is dropped.
- The current owner account becomes a site Owner, and its categories become its collection.
- Signing in claims every pending invite for the verified email, from every inviter. The `/access-pending` page is
  removed: an account with no grants still has its own collection.
- Disable sets the Supabase Auth ban (`auth.users.banned_until`). An open session keeps working until its access
  token expires (up to an hour). Enable clears the ban.
- Remove deletes the `auth.users` row. Their categories, items and everything below cascade away; their grants and
  invites go with them. Storage objects do not cascade, so the app deletes them from the returned paths.
- Guards: an Owner cannot disable or remove their own account, and the last Owner cannot be removed or demoted.

## Data model

| Change | Detail |
|---|---|
| `categories.owner_id` | `uuid not null default auth.uid() references auth.users on delete cascade`. Backfilled with the current owner. Indexed. |
| `tags.owner_id` | Same shape, backfilled. The unique index becomes `(owner_id, lower(name))`. |
| `collection_invites.invited_by` | `uuid not null default auth.uid() references auth.users on delete cascade`, backfilled. Primary key becomes `(invited_by, email)`; `invite_categories` gains `invited_by` and references that key. |
| `members_single_owner` | Dropped. |

Unchanged: `member_categories` (shape), `ai_credentials`, `assistant_preferences`, `inbox_photos` (already per
person), and every table whose access follows the item's category.

## Permission helpers

`is_owner()` currently mixes two checks. It is replaced by:

- `session_ok()`: the existing session rules, unchanged. A browser session must be aal2 when the account has a
  verified authenticator; an OAuth token must belong to an approved client with active consent. Applies to every
  account, not only the owner.
- `is_site_owner()`: `members.role = 'owner'` and `session_ok()`. Used for blog posts, blog photos, account
  management and granting the Owner role.
- `category_role(cat)`: `'owner'` when `categories.owner_id = auth.uid()` and `session_ok()`, else the caller's
  `member_categories.role`, else null.
- `can_view`, `can_edit`, `can_see_money`: unchanged definitions on top of `category_role`.
- `owns_category(cat)`: `category_role(cat) = 'owner'`.

Every current `is_owner()` use is reassigned:

| Use | Becomes |
|---|---|
| Categories and fields: create, edit, delete | `owns_category` (insert: `owner_id = auth.uid()`) |
| Category icons storage | Owner of the category in the object path |
| `member_categories`, `collection_invites`, `invite_categories` writes | Owner of the category; invites also `invited_by = auth.uid()` |
| Tags: rename, delete, merge | `tags.owner_id = auth.uid()` |
| `add_item_tags` | Tags created under the item's category owner; a tag may only be attached to items of the same owner |
| `set_item_cover`, `add_journal_text`, `merge_items` | Their owner branch becomes `owns_category` of the item's category; editor rules unchanged |
| `set_blog_image` | `is_site_owner()` |
| `due_reminders` | Service role only, as now; returns each row's category owner |
| `restore_collection` | Caller's own collection only (see Backup and restore) |
| Blog posts, blog photos | `is_site_owner()` |
| `has_owner_rights()` (MCP) | `session_ok()` |

## Sharing and invites

- New `share_categories(p_email text, p_grants jsonb)`, security definer. The caller must own every category in
  `p_grants`. If an account has that verified email, the grants go straight into `member_categories` and it
  returns `'granted'`. Otherwise it upserts `collection_invites` and `invite_categories` for the caller and returns
  `'invited'`. Users never list other accounts.
- The invite email text matches the result: "shared with you" for an existing account, sign-up link otherwise.
- Email visibility on `members`: your own row, people who have grants on your categories, and owners of
  categories you can view.
- `require_invite` (sign-up trigger) is unchanged: any pending invite for the email allows sign-up; the very first
  account bootstraps the site.

## Site Owner functions

All security definer and refused unless `is_site_owner()`:

- `list_accounts()`: user id, email, created, last sign-in, disabled, site role.
- `set_account_disabled(p_user uuid, p_disabled boolean)`.
- `set_site_role(p_user uuid, p_role text)`: `owner` or `member`.
- `remove_account(p_user uuid)`: returns the storage paths (photos, thumbnails, attachments, category icons) of the
  removed collection before deleting.

## Pages and app code

- `Member` carries the site role and `access: Record<categoryId, 'owner' | 'editor' | 'auditor' | 'viewer'>`,
  with `'owner'` for categories the account owns. `canView`, `canEdit`, `canSeeMoney` treat `'owner'` like today's
  owner.
- `requireOwner` splits into `requireSiteOwner` (blog, Accounts) and `requireCategoryOwner(categoryId)` (category
  settings, grants, status, merges).
- Sidebar:
  - Collection: your own categories. Empty state offers Add a category to everyone.
  - Shared with me: one entry per person sharing with you, opening `/shared/<ownerId>` with only the categories
    they share. Hidden when nothing is shared.
  - Categories, Sharing, Tags: available to everyone, scoped to your own collection.
  - Accounts: site Owners only. Disable/Enable, Remove, Make/Remove Owner.
- Search, insurance report, today's actions and rotation follow RLS and cover your categories plus shared ones.
  Collection totals count only categories where you can see money.
- Sharing page: same layout, limited to your categories. One Share form calls `share_categories`.
- Connector: any account can connect (`canConnect` is true for everyone). `list_categories` reports `owner` for
  your own categories.

## Backup and restore

- Download: categories you own and everything under them, plus your grants and invites keyed by email.
- Restore: replaces only your collection. Grants are restored for emails that have accounts and become invites for
  the rest.
- Backups made before this change restore into the restoring account's collection.

## Reminders

`due_reminders` returns the category owner. The daily job sends each owner one email with their own dates.

## Rollout

- One forward migration. Backfills `owner_id`, `invited_by` and tag owners with the current owner. Existing members
  keep their grants (now under Shared with me) and gain an empty collection.
- The current owner sees no change and remains the only site Owner until another is added.
- The first PR (data model and permissions) keeps the current app working: the owner still owns every category, so
  its access is unchanged.

## Errors

- Sharing a category you do not own: refused by the database, shown as 403.
- Removing or disabling yourself, or removing or demoting the last Owner: refused with a clear message.
- Remove succeeds but storage cleanup fails: the account and rows are gone; leftover paths are logged for manual
  cleanup.
- Sign-in by a disabled account: Supabase's ban error is shown as "This account is disabled."

## Testing

Red/green, as usual.

- Database (`supabase test db`): two collections are isolated until shared; viewer, auditor and editor on a shared
  category; tags do not leak between owners; invites from several inviters are all claimed; `share_categories`
  grants or invites; site Owner functions allowed for Owners and refused for others; disable and remove guards.
  Existing tests move from one global owner to per-category owners.
- TypeScript (`npm test`): role helpers, Shared with me menu and page, Accounts page, Sharing scoped to owned
  categories, export limited to your own collection.
- After deploy: a second account sees only its own empty collection plus what is shared with it.

## Delivery

1. Data model and permissions: migration and database tests.
2. App permissions, Collection and Shared with me, Categories, Sharing and Tags for everyone.
3. Accounts page and site Owner functions.
4. Backup and restore, reminders per owner.
