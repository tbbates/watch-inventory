# Watch Inventory Implementation Plan

> Implement in order and verify each area before release.

**Goal** Build and deploy the approved first release of Watch Inventory.

**Architecture** Next.js renders HTML pages, validates mutations, and applies session checks. HTMX swaps filtered collection results and other HTML fragments. Supabase policies enforce the same access rules for database rows and storage objects.

**Tech stack** Next.js, TypeScript, HTMX, Supabase Auth, PostgreSQL, Supabase Storage, Discord WidgetBot, GitHub Actions, and Vercel.

**Design** [Watch Inventory](../specs/2026-12-06-watch-inventory.md)

## Foundation and access

- [ ] Set up a TypeScript Next.js project with pinned dependencies, HTMX, and local environment documentation.
- [ ] Implement Supabase sessions and email password flows, including password recovery and invited user setup.
- [ ] Create database migrations for collection memberships, invitations, watches, photos, journal entries, and blog posts. Set policies for each role and validate them using owner, editor, viewer, and unrelated users.
- [ ] Verify expired or revoked invitations and role changes deny access without deleting accounts.

## Collection

- [ ] Implement the mobile-friendly gallery, sortable table, and server-side search and filters. Verify HTMX updates and direct URLs produce the same results.
- [ ] Build watch forms and detail pages. Verify that empty optional fields save correctly and duplicate references can represent distinct watches.
- [ ] Implement private photo uploads and cover selection, and verify viewers cannot upload. Include original files in the owner archive.
- [ ] Implement chronological journals, role restrictions, and owner-only permanent watch deletion and data export.

## Blog and discussion

- [ ] Build draft management, preview, and public post routes. Verify draft content and private collection links and photos cannot be fetched anonymously.
- [ ] Add optional WidgetBot discussion with a default channel, an override, and a link to open Discord.

## Release

- [ ] Run local checks, database permission tests, and browser smoke checks.
- [ ] Add GitHub Actions to verify pull requests and apply production migrations before deploying the verified application from main.
- [ ] Push to tbbates/watch-inventory, connect Supabase and Vercel, and verify the live application.
