# Zeit Safe (watch-inventory) handoff

## Current state

Zeit Safe is deployed and live at `https://zeitsafe.com`, served by Vercel over HTTPS with a valid certificate. The repository `tbbates/watch-inventory` is public. The first release is on `main` at `473e2d1`; the production release workflow has deployed `main` successfully once (run `47836006464`).

The app uses Next.js 16, TypeScript, HTMX, Supabase Auth, PostgreSQL and Storage, and Vercel. It provides a private watch gallery and sortable table, manual watch entry, photos, per-watch journals, email and password sign-in, owner/editor/viewer permissions, an owner ZIP export, and a public blog. Blog discussions use an optional utterances embed backed by a public GitHub repository.

The product design is in [docs/superpowers/specs/2026-12-06-watch-inventory.md](docs/superpowers/specs/2026-12-06-watch-inventory.md). Setup and deployment configuration are in [README.md](README.md). The release workflow is in [.github/workflows/production.yml](.github/workflows/production.yml).

## Branch `feat/bigchange` (not on `main`, not deployed)

All work below lives on `feat/bigchange`, branched from `main`. `main` is still the deployed first release. Nothing here is live until it reaches `main` and the production workflow deploys it.

The utterances + branding change is committed on the branch (`f83e473`); the multi-category feature is implemented but uncommitted in the working tree (see its own section below). Both are off `main`.

### Utterances + branding (committed, `f83e473`)

- Replaced the Discord/WidgetBot blog discussion embed with utterances, keyed per post by slug and backed by a public GitHub repo named in `UTTERANCES_REPO`. Removed the Discord channel field and its validation from the blog editor and save path, and the unused `discordId` helper.
- Renamed the site to Zeit Safe (page title suffix and header wordmark).
- Added a PNG favicon at `public/favicon.png` (from the supplied clock-icon image, downsized to 256 px) and a `<link rel="icon">` in the page head.
- Updated `.env.example`: `UTTERANCES_REPO` replaces the `DISCORD_*` variables.
- Added two unit tests covering the utterances embed.
- Local checks pass: `npm run check`, `npm test` (5/5), `npm run build`.

Files: `lib/views.ts`, `lib/blog.ts`, `lib/model.ts`, `public/site.js`, `public/favicon.png`, `.env.example`, `.gitignore`, `test/inventory.test.ts`.

To make it live: install the utterances GitHub App on `tbbates/watch-inventory` with Issues enabled; confirm the `UTTERANCES_REPO` production variable in Vercel is exactly `tbbates/watch-inventory`; push `main`; run the production workflow.

## Production setup (done and verified on 2026-12-07)

- Access: Supabase and Vercel claude.ai connectors are both authenticated.
- Database: the committed migration is applied to `ekfycutveoetrawqdjob` and verified (six public tables, RLS on, two storage buckets). Security advisors reviewed: the `published_blog_posts` SECURITY DEFINER view and the `claim_collection_invite`/`set_watch_cover` functions are intentional. A pre-existing `public.rls_auto_enable()` event-trigger function (auto-enables RLS on new public tables, owned by postgres, not from this migration) trips the anon-executable advisory but is benign; optionally revoke its execute from anon/public to silence it.
- Auth config: Email provider and confirmation on; Site URL `https://zeitsafe.com`; redirect URLs `https://zeitsafe.com/auth/confirm` and `https://zeitsafe.com/auth/confirm?recovery=1`; Confirm signup (`type=email`) and Reset password (`type=recovery`) templates set.
- SMTP: custom SMTP through Proton (`smtp.protonmail.ch`) is configured. A live password-reset email to the owner sent and arrived, confirming SMTP, Site URL, redirect allow-list, and the reset template end to end.
- Vercel: project `watch-inventory` in team `bates`. Node 24.x, install command `npm ci`, framework Next.js, Git integration disconnected, Vercel Authentication off. Production env vars set: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `APP_ORIGIN=https://zeitsafe.com`, and `UTTERANCES_REPO`.
- Domain: `zeitsafe.com` (apex) attached and verified. DNS at Namecheap with apex A records `216.150.1.1` and `216.150.16.1`; Vercel reports the domain configured. `www` is not configured.
- GitHub: the `production` environment holds the `SUPABASE_PROJECT_REF` variable and the `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`, and `SUPABASE_DB_PASSWORD` secrets. The owner set these through the GitHub UI; the local `gh` login (`bradbates`) has write, not admin, so it can trigger the workflow but cannot read or change the secrets.
- Owner: the owner Auth user `tbbates@gmail.com` (`5c1d4ed3-4365-46cd-857a-ad08d54c2988`) was created with Auto Confirm, and its `public.members` row with role `owner` is inserted. Password sign-in does not depend on SMTP.

Key references: `SUPABASE_PROJECT_REF` is `ekfycutveoetrawqdjob`; `VERCEL_ORG_ID` is `team_jn0BRDrtyglrFMrK6e6G0S1A`; `VERCEL_PROJECT_ID` is `prj_NkyZNzhoKneZ0xRLFCncRQMWPrmB`.

## Remaining work

1. Push the pending change to `main` and deploy it through the production workflow.
2. Install the utterances GitHub App on `tbbates/watch-inventory`, enable Issues, and confirm the `UTTERANCES_REPO` production variable equals `tbbates/watch-inventory`. Then verify a discussion renders and a comment posts on a published post.
3. Step 7 live verification on `https://zeitsafe.com`: owner sign-in, invitation signup, password recovery (confirm the reset link completes a password change), all three roles (owner, editor, viewer), photo access, ZIP export, and the public blog.
4. Optional: configure `www.zeitsafe.com`; drop the unused `discord_channel_id` column with a migration; enable GitHub secret scanning and push protection on the now-public repo.

## Multi-category feature (branch `feat/bigchange`, not deployed)

The watches-only model is being generalized to owner-defined categories with per-category fields, generic items, and per-category sharing. Spec: `docs/superpowers/specs/2026-12-07-jewelry-categories-design.md`. Plan: `docs/superpowers/plans/2026-12-07-jewelry-categories.md`.

Done on the branch and passing `npm run check`, `npm test` (8), and `npm run build`:
- Migration `supabase/migrations/20261208000000_multi_category.sql`: categories, category_fields, items, item_values, item_photos, member_categories, invite_categories; per-category RLS helpers (`is_owner`, `category_role`, `can_view`, `can_edit`, `item_category`); `set_item_cover`; migrates watch rows into a Watches category; reuses the `watch-photos` bucket for item photos and adds a `category-icons` bucket. Not applied to any database yet.
- App rewritten to the generic model: `lib/model.ts` (field value parsing, per-category `canView`/`canEdit`, `grantsFromForm`), `lib/http.ts` (member loads per-category grants), `lib/collection.ts` (category chooser, item list/detail/form/journal), `lib/categories.ts` (owner category + field management), `lib/views.ts`, `lib/media.ts` (item photos, category icons, multi-category export), `lib/sharing.ts` (per-category role matrix), `lib/blog.ts` (associated item), `app/[[...path]]/route.ts` (routes `/c/<cat>`, item detail, `/categories`, `/icon/<cat>`).
- `supabase/tests/permissions.test.sql` rewritten for per-category access.

Not done / must do before merging to `main`:
- Validate the migration and permission tests on a local Supabase stack (`supabase start`, `supabase db reset`, `supabase test db`). Neither has been run against a database.
- Manually exercise the app against the local stack (category CRUD, item CRUD with each field type, photos, per-category sharing, blog).
- **Do not merge to `main` until validated and ready to deploy as one unit:** the production workflow runs `supabase db push` on push to `main`, and this migration drops the `watches` table.
- Install the utterances GitHub App on the repo and confirm `UTTERANCES_REPO`.

## Notes

- Migration history: the MCP `apply_migration` recorded the migration under timestamp `20261207131006`; it was realigned in `supabase_migrations.schema_migrations` to the repo file version `20261206000000` so `supabase db push` treats it as already applied. Keep this alignment if the migration is ever reapplied.
- A gitleaks scan of full history (3 commits) found no secrets. Only `.env.example` is tracked; `.env.local` and `.envrc` are gitignored. The app ships only the Supabase publishable key; the service-role key and DB password live only in Vercel/GitHub secrets.
- `.DS_Store` is now in `.gitignore`; the untracked `.DS_Store` files under the repo root, `app/`, and `docs/` are ignored and must not be staged.
- The owner deliberately shares purchase prices and serial numbers with both viewers and editors. A published blog post exposes only fields and images the owner puts into the post; its associated private watch ID stays out of the public blog view.
