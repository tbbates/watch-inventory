# Multi-collection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every account owns its own collection, shares categories with others, and sees shares under Shared with me; site Owners manage accounts.

**Architecture:** Add `owner_id` to categories (and tags, and `invited_by` to invites). Split `is_owner()` into `session_ok()` and `is_site_owner()`, and make `category_role()` return `owner` for the category's owner. Item-level policies already follow the category, so they keep working. Spec: `docs/superpowers/specs/2026-12-29-multi-collection-design.md`.

**Tech Stack:** Supabase Postgres (RLS, plpgsql), Next.js route handler, TypeScript, node:test, `supabase test db`.

## Global Constraints

- Red/green: a failing test before each change.
- One forward migration per PR; never edit applied migrations.
- The current owner sees no change after any PR.
- No commits or pushes without the owner asking.
- Local stack via podman: `export DOCKER_HOST="unix://$(podman machine inspect --format '{{.ConnectionInfo.PodmanSocket.Path}}')"`.

---

## PR 1: Data model and permissions

Files:
- Create: `supabase/migrations/20261229010000_multi_collection.sql`
- Create: `supabase/tests/collections.test.sql`
- Modify: existing `supabase/tests/*.test.sql` fixtures (owner columns)

### Task 1: Two isolated collections

- [ ] Write `collections.test.sql`: two accounts each own a category; each sees only its own category, items and values; neither can edit or create fields in the other's; a site Owner gets no access to another account's categories; category names may repeat across owners.
- [ ] Run `supabase test db`; expect failure (no `owner_id`).
- [ ] Migration: `session_ok()`, `is_site_owner()`, `categories.owner_id` (backfilled with the current owner, ownerless seed rows removed), unique `(owner_id, name)`, `category_role()` returns `owner` for the owner with `session_ok()`, `owns_category()`, new categories/fields/member grant policies, category icon storage policies (fixing the read policy's `name` reference), blog policies and `set_blog_image` on `is_site_owner()`, `has_owner_rights()` on `session_ok()`, drop `members_single_owner`.
- [ ] Add `owner_id` to category fixtures in existing tests; run all DB tests green.

### Task 2: Tags per owner

- [ ] Test: the same tag name exists for two owners; tags never show across owners; an editor on a shared category creates tags owned by the category owner; a tag cannot be attached to another owner's item; only the tag owner renames, deletes or merges.
- [ ] Migration: `tags.owner_id` (backfilled), unique `(owner_id, lower(name))`, tag policies on `owner_id`, `add_item_tags` and `merge_tags` scoped to owners, restrictive `item_tags` insert check via definer helpers.
- [ ] Fix tag fixtures; green.

### Task 3: Invites and sharing

- [ ] Test: two owners invite the same email; signing up and claiming gets both grants; `share_categories` grants directly to an existing account (`granted`) and invites otherwise (`invited`); sharing another owner's category is refused; each owner sees only their own invites; members see the email of owners who share with them, and owners see grantees.
- [ ] Migration: `invited_by` on `collection_invites` and `invite_categories` (keys become `(invited_by, email)`), invite policies, `members_read` scoped to sharing relationships, `members_revoke` on `is_site_owner()`, `claim_collection_invite()` gives every verified account a members row (the first account becomes Owner) and claims every invite, `share_categories()`.
- [ ] Fix invite fixtures; green.

### Task 4: Restore and cleanup

- [ ] Existing `restore.test.sql` stays green: restore fills `owner_id`/`invited_by` with the caller, deletes only the caller's categories and tags, and requires `is_site_owner()`.
- [ ] Drop `is_owner()`; the drop fails if anything still depends on it.
- [ ] `npm test`, `npm run check`, `npm run build`, `supabase test db` all green. Recommend commit message.

## PR 2: App permissions and navigation

- `Member.access` gains `'owner'` for owned categories (`lib/http.ts`, `lib/mcp/auth.ts`); `canView/canEdit/canSeeMoney/canConnect` updated (`lib/model.ts`).
- `requireOwner` splits into `requireSiteOwner` and `requireCategoryOwner` (`lib/http.ts`); call sites in categories, sharing, tags, media, inbox, backup, blog.
- Collection shows owned categories; `/shared/<ownerId>` and Shared with me menu (`lib/collection.ts`, `lib/views.ts`, route).
- Categories, Sharing, Tags for everyone, scoped to owned categories; Share form calls `share_categories`; email wording per result (`lib/sharing.ts`).
- Remove `/access-pending`.
- Tests in `test/*.test.ts` for each.

## PR 3: Accounts page and site Owner functions

- Migration: `list_accounts()`, `set_account_disabled()`, `set_site_role()`, `remove_account()` with guards; DB tests.
- `/accounts` page, Owner-only nav link, storage cleanup on remove, disabled sign-in message; TS tests.

## PR 4: Backup, restore, reminders per owner

- Export only owned categories and below, grants and invites keyed by email (`lib/backup.ts`).
- `restore_collection` replaces only the caller's collection; any account may restore its own.
- `due_reminders` returns the category owner; job emails each owner (`lib/reminders.ts`).
- DB and TS tests.
