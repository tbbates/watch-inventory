# Watch Inventory handoff

## Current state

The first revision is committed on `main` in `tbbates/watch-inventory` at `473e2d1` (`feat: add watch inventory first release`). The app is implemented and tested locally. Production deployment and live verification are pending.

The app uses Next.js 16, TypeScript, HTMX, Supabase Auth, PostgreSQL and Storage, and Vercel. It provides a private watch gallery and sortable table, manual watch entry, photos, per-watch journals, email and password sign-in, owner/editor/viewer permissions, an owner ZIP export, and a public blog. Blog discussions use an optional WidgetBot embed backed by the owner's Discord server.

The product design is in [docs/superpowers/specs/2026-12-06-watch-inventory.md](docs/superpowers/specs/2026-12-06-watch-inventory.md). Setup and deployment configuration are in [README.md](README.md). The release workflow is in [.github/workflows/production.yml](.github/workflows/production.yml).

## Verification completed

- Node.js 24 typecheck, three unit tests, and the production build passed.
- GitHub Actions YAML passed `actionlint`.
- Local Supabase permission tests passed for collection roles and private storage.
- Application checks passed for sign-in, invitations, watch creation, search, photo upload and access, journal entries, ZIP export, public blog publication, and draft image isolation.
- The local email flow passed for invitation signup, confirmation, and password reset.
- A browser check at mobile width passed for sign-in, watch creation, HTMX journal updates, table switching, filtering, and horizontal overflow.

These checks used disposable local accounts and a local Supabase stack. They do not establish that production services are configured or deployed.

## Production work remaining

1. Establish access to the intended Supabase and Vercel accounts. The Supabase connector returned `Unauthorized`, and the Vercel CLI reported a logged-out session. GitHub's CLI could push by SSH after loading the local `.envrc`, but its API request for Actions runs returned 404. The state of the production workflow run remains unverified.
2. Create or identify the production Supabase project. Apply the committed migration and configure its API URL and publishable key in Vercel. Enable email/password sign-in, email confirmation, callback URLs, email templates, and an SMTP provider for production mail.
3. Create or identify the Vercel project. Set Node.js 24 and the production app variables listed in `README.md`.
4. Configure the GitHub `production` environment with the Supabase project reference and the Supabase and Vercel secrets listed in `README.md`. The workflow runs checks, builds the app, applies migrations, and deploys from `main`. Run it from the current `main` after configuration.
5. Create and confirm the owner's Supabase Auth account, then insert the owner membership using the SQL in `README.md`.
6. Configure the Discord server and discussion channel IDs when available. Verify the WidgetBot discussion on a published post.
7. Verify the live origin, including sign-in, invitation signup, password recovery, all three access roles, photo access, export, public blog, and Discord discussion. Record the production URL and deployment result here.

## Local notes

The repository's `.envrc` contains Git SSH settings. `.envrc` and `.env.local` are ignored by Git. The first commit was unsigned because the configured GPG identity had no local secret key. The disposable local Supabase stack and test servers were stopped after verification.

The owner deliberately shares purchase prices and serial numbers with both viewers and editors. A published blog post exposes only fields and images the owner puts into the post. Its associated private watch ID stays out of the public blog view.
