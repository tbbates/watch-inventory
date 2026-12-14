# Zeit Safe (watch-inventory) handoff

## Current state

Zeit Safe is live at `https://zeitsafe.com`, served by Vercel over HTTPS. `main` is deployed; the production workflow applies Supabase migrations and deploys on every push to `main`. The repository `tbbates/watch-inventory` is public.

It is a private multi-category collection with a public blog. The owner defines categories (seeded: Watches, Rings, Bracelets, Necklaces, Earrings) each with an uploaded icon and owner-defined fields; items belong to a category and carry per-field values. Each item has its own journal. Sharing is per category per person (editor, viewer, or none); the owner has full access to all categories. Public blog posts can enable utterances discussions. Stack: Next.js 16, TypeScript, HTMX, Supabase (Auth/Postgres/Storage), Vercel.

Spec: `docs/superpowers/specs/2026-12-07-jewelry-categories-design.md`. Plan: `docs/superpowers/plans/2026-12-07-jewelry-categories.md`. Setup/deploy: `README.md`. Release workflow: `.github/workflows/production.yml`.

## Shipped and verified on prod (2026-12-07)

- First release, then utterances/branding (Zeit Safe + favicon), then the multi-category rebuild, then human-readable field labels — all merged to `main` and deployed successfully.
- UI refresh + collection tweaks: adopted the **Vault** theme in `public/site.css` (light/dark following `prefers-color-scheme`, Cormorant Garamond + Inter loaded from Google Fonts in `lib/views.ts`, every color tokenized); collection grid now hides the "No icon" placeholder and drops link underlines; category icon **Remove** and item-photo removal are hover-× overlays, plus **multi-select bulk** photo removal (new `photos/remove` route + `photosRemove`); category **icon-only** display via the new `categories.hide_name` column and a "show only the icon" toggle in the editor. Deployed; UI verified on prod.
- Supabase `ekfycutveoetrawqdjob` migration history: `20261206000000`, `20261208000000` (multi-category), `20261209000000` (field labels), `20261210000000` (category `hide_name` column), `20261211000000` (`hide_name` update grant). `watches`/`watch_photos` dropped; `categories`, `category_fields`, `items`, `item_values`, `item_photos`, `member_categories`, `invite_categories` in place with per-category RLS. Five seeded categories, 47 fields, all with friendly labels (no snake_case).
- Owner Auth user `tbbates@gmail.com` (`5c1d4ed3-4365-46cd-857a-ad08d54c2988`), `public.members.role = 'owner'`.
- Auth config: Email provider + confirmation on; Site URL `https://zeitsafe.com`; redirect URLs `.../auth/confirm` and `.../auth/confirm?recovery=1`; signup/recovery templates set; custom SMTP via Proton (`smtp.protonmail.ch`), a live password-reset email was received.
- Vercel project `watch-inventory` (team `bates`): Node 24.x, install `npm ci`, Next.js, Git integration off, Vercel Auth off. Production env: `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `APP_ORIGIN=https://zeitsafe.com`, `UTTERANCES_REPO=tbbates/watch-inventory`.
- Domain `zeitsafe.com` (apex) on Vercel; DNS at Namecheap, apex A records `216.150.1.1` and `216.150.16.1`. `www` not configured.
- GitHub `production` environment: variable `SUPABASE_PROJECT_REF=ekfycutveoetrawqdjob`; secrets `VERCEL_ORG_ID=team_jn0BRDrtyglrFMrK6e6G0S1A`, `VERCEL_PROJECT_ID=prj_NkyZNzhoKneZ0xRLFCncRQMWPrmB`, `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`. The local `gh` login (`bradbates`) has write, not admin.

## Recently committed

- **Category icon title field** (`71d370b`, plus migration fix `14cb45f`). New `categories.icon_title` column (migration `20261212000000_category_icon_title.sql`, with its own `update (icon_title)` grant) and a text input in the category editor; the collection-grid icon renders it as `title`/`alt`, falling back to the name. Deploy to prod not re-verified this session.
- Danger color brightened (`929e63e`, `bebe700`).

## Open bug: item photo upload fails (2026-12-14)

Uploading a 3.7 MB image on an item page (eg: `/c/6e38ae48-.../4a3e7214-...`) shows "The request could not be completed. Try again." That text is the generic 503 thrown by `ensure()` in `lib/http.ts`, so a Supabase call in `upload()` (`lib/media.ts`) returned an error. Size is not the cause: uploads go browser to Supabase via a signed URL (no Vercel body limit) and the `watch-photos` bucket limit is 20 MB.

Unconfirmed hypothesis: the `complete` stage calls `bucket.info(path)`, a `select` on `storage.objects`. Since `20261208000000`, `item_objects_read` only allows reads when an `item_photos` row with that path exists, but `upload()` inserts that row after `info()`. If so, every item photo upload fails regardless of size and leaves an orphaned object. `icon_objects_read` has the same shape (needs `icon_path = name` before it is saved). A candidate fix (not written, user declined for now) is a new migration making the read policy authorize by the item-id path prefix, like `item_objects_upload`.

Next step: read the actual error. Logs were not reachable this session: the Vercel MCP `get_runtime_logs` returned 403, the Supabase MCP `query_logs` returned a permission error, and the Vercel CLI is not installed. Check Supabase dashboard Logs > Storage right after a failed upload, or `npx vercel logs --scope bates --project watch-inventory`. DevTools should show whether the failing request is the `stage=complete` POST (after a successful PUT to supabase.co). Note the server only logs the error code (`Supabase request failed <code>`), not the message.

## Outstanding

1. Install the **utterances GitHub App** on `tbbates/watch-inventory` with Issues enabled, so blog discussions can post. `UTTERANCES_REPO` is already set in Vercel.
2. End-to-end click-through on prod as owner and as an invited member: category + field management, item create/edit per field type, item photos, item journal, per-category sharing, blog publish + discussion. Not yet exercised against prod.
3. Optional: configure `www.zeitsafe.com`; add category reordering and item-list facet filters (the item list currently offers search + sort only); enable GitHub secret scanning / push protection.

## Notes

- **Local validation was not possible here.** The full local Supabase stack would not start (colima/QEMU emulation + RAM: analytics/vector/rest/auth containers OOM or crashed). Instead, the multi-category migration was validated by running it in full against the production schema inside a rolled-back transaction (applies clean, nothing persisted), and the field-label migration the same way. `supabase/tests/permissions.test.sql` was rewritten for the per-category model but has never been executed by `supabase test db` — run it if a local stack can be brought up (give the VM ~8 GB; the analytics/vector services can be disabled locally).
- The CI also runs `npm run check`, `npm test`, and `npm run build` on every push; all pass.
- **Never apply migrations out-of-band.** CI (`production.yml`) runs `supabase db push` from `supabase/migrations/`; applying through the Supabase MCP or SQL editor records a mismatched version and breaks every later deploy. This happened with the `hide_name` migration (remote recorded `20261207215527` from an MCP apply vs the file's `20261210000000`), which failed `db push` and blocked deploys. Fixed by re-stamping the remote `supabase_migrations.schema_migrations` row to `20261210000000`, then `gh run rerun`. Column-level grants matter too: `grant update (cols)` on a table means a newly added column needs its own grant (done for `hide_name` in `20261211000000` and `icon_title` in `20261212000000`).
- Migration ordering learned the hard way: drop the `published_blog_posts` view and the blog-photos storage policies before dropping `blog_posts.discord_channel_id`/`collection_role()`, and add the `members` owner|member check only after converting old editor/viewer rows. These are already handled in `20261208000000`.
- Field `label` is the display name; item form inputs key off the field id, so relabeling is display-only. New owner-created fields use whatever label the owner types.
- A gitleaks scan of history found no secrets. Only `.env.example` is tracked; `.env.local`, `.envrc`, and `.DS_Store` are gitignored. The app ships only the Supabase publishable key; the service-role key and DB password live only in Vercel/GitHub secrets.
- The owner deliberately shares purchase prices and serial numbers with viewers and editors. A published blog post exposes only fields and images the owner puts into the post; a post's associated private item stays out of the public blog view.
