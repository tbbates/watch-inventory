# Watch Inventory

Zeit Safe is a private collection and journal with an owner-published public blog. The owner defines categories (Watches, Rings, Bracelets, Necklaces, Earrings, and any others) with their own uploaded icon and fields; items belong to a category and carry those fields. Access is granted per category per person (editor, viewer, or none). It uses Next.js and TypeScript on Node.js 24, HTMX bundled from the `htmx.org` npm package, Supabase for Auth, PostgreSQL, and Storage, and Vercel for hosting. Public blog posts can enable discussion through utterances.

## Local setup

Install Node.js 24 and the [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started). Use a separate Supabase development project or run the local Supabase stack with Docker. From the project root, run `supabase start` and use `supabase status` to get the local API URL, publishable key, and mail inbox URL. A fresh local stack applies the repository migrations. Use `supabase migration up` to apply pending migrations to an existing local stack.

```sh
npm ci
cp .env.example .env.local
```

Fill in `.env.local`, then run `npm run dev` and open `http://localhost:3000`. Keep local configuration such as `.env.local` and `.envrc` outside version control.

| Variable | Value |
| --- | --- |
| `SUPABASE_URL` | Supabase API URL for the target project or local stack. |
| `SUPABASE_PUBLISHABLE_KEY` | Publishable API key for the same target. |
| `APP_ORIGIN` | App origin without a trailing slash. Use `http://localhost:3000` locally and the canonical HTTPS origin in production. |
| `UTTERANCES_REPO` | Public GitHub repo (`owner/name`) backing utterances blog discussions. Install the utterances GitHub App on that repo with Issues enabled. |

Run the same checks as CI with `npm run check` (TypeScript), `npm test`, and `npm run build`.

## Supabase email authentication

Enable email/password sign-in and email confirmation. In Supabase **Authentication → URL Configuration**, set **Site URL** to `APP_ORIGIN`. Allow the exact redirect URLs that the app sends to Supabase. Use the corresponding local origin in the development Auth configuration, and test local messages through the inbox shown by `supabase status`.

The server-side email flow expects the app's `/auth/confirm` route to exchange the token hash for a Supabase session. Set the **Confirm signup** and **Reset password** email links to the following, respectively. The callback sends recovery sessions to the app's password reset form and handles sign-up confirmations separately. Check the route names against the app before turning on email delivery.

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email">Confirm your email</a>
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=recovery">Reset your password</a>
```

Use a standard SMTP provider through [Supabase custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp) for production sign-up confirmation and password recovery. The built-in sender is restricted to project team addresses. Turn off link tracking for authentication emails and test both links against the production origin. See [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates) and [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls).

## Bootstrap the first owner

Apply the migrations first. Create the owner's account in Supabase Auth and confirm its email. Copy the owner's user UUID from **Authentication → Users**. In the SQL Editor for the same project, replace the sample UUID and run the following. Verify that the returned email and role match the intended owner. Zero rows means the UUID did not match a confirmed user with an email address.

```sql
insert into public.members (user_id, email, role)
select id, lower(email), 'owner'
from auth.users
where id = '00000000-0000-0000-0000-000000000000'::uuid
  and email is not null
  and email_confirmed_at is not null
on conflict (user_id) do update
set email = excluded.email, role = excluded.role
returning user_id, email, role;
```

The owner signs in, creates an access invitation for each recipient's email and intended role, and shares the app's signup URL with that recipient. Recipients sign up with the invited email address and confirm it.

Sign-up is by invitation only. Once the owner exists, the database refuses any new Auth user, including one added in the Supabase dashboard, whose email has no pending invitation. On first sign-in the owner must set up an authenticator app (TOTP), and owner rights then need a two-factor session. Members can turn two-factor on under **Two-factor**. Add a second authenticator as a backup. If every authenticator is lost, delete the user's MFA factor in the Supabase dashboard under **Authentication → Users**, then sign in and set up a new one.

## Claude connector (MCP)

`/mcp` is a Model Context Protocol server for Claude. It signs in through Supabase Auth's OAuth 2.1 server; the consent page is `/oauth/consent`.

- In Supabase, under **Authentication → OAuth Server**, turn the server on, set the authorization path to `/oauth/consent` and allow dynamic client registration. The Site URL must be `APP_ORIGIN`. `supabase/config.jsonc` mirrors this for local work.
- In Claude, add a custom connector with the URL `APP_ORIGIN/mcp` and sign in. The owner and members with edit access to a category can connect; the consent page needs full two-factor sign-in.
- Tokens issued to connected apps can read what the member can see and add journal entries, journal links and tags. The database refuses every delete and every other edit for those tokens, even if they call Supabase directly.
- The owner's token gets owner rights only for an app approved on the consent page. Remove access in Claude's connector settings or by revoking the grant in Supabase.

## Production release

1. Provision the production Supabase project. Use its project reference for migrations and its matching API URL and publishable key for the app. Keep the SQL migrations under `supabase/migrations/`. The workflow runs `supabase db push --remote="$SUPABASE_PROJECT_REF" --yes` with the Supabase CLI. See [Supabase hosted CLI targets](https://supabase.com/docs/guides/local-development/local-and-hosted-projects).
2. Create a Vercel project for CLI deployments. Set the framework to Next.js, the root directory to the repository root, Node.js to 24.x, and the Install Command to `npm ci`. Add the app variables above to Vercel's **Production** environment so the production build and runtime can use them. Keep the Git integration disconnected so the GitHub Actions workflow controls release timing. See [Vercel project settings](https://vercel.com/docs/project-configuration/project-settings), [Git settings](https://vercel.com/docs/project-configuration/git-settings), and [Vercel's GitHub Actions guide](https://vercel.com/kb/guide/how-can-i-use-github-actions-with-vercel).
3. In the GitHub repository settings, create an Actions environment called `production` and allow deployments from `main`. Add the following configuration to that environment.

| Kind | Name | Source |
| --- | --- | --- |
| Variable | `SUPABASE_PROJECT_REF` | Production project reference from Supabase. |
| Secret | `SUPABASE_ACCESS_TOKEN` | Supabase personal access token with access to the production project. |
| Secret | `SUPABASE_DB_PASSWORD` | Production Supabase database password. |
| Secret | `VERCEL_TOKEN` | Vercel access token scoped to the account or team that owns the project. |
| Secret | `VERCEL_ORG_ID` | Vercel account or team ID that owns the project. |
| Secret | `VERCEL_PROJECT_ID` | Vercel Project ID from the project's General settings. |

Pull requests run CI with fixture values and no deployment credentials. Pushes to `main` and manual runs from `main` run the same checks, then build Vercel production output, apply Supabase migrations, and deploy the prebuilt output. GitHub lets the active production run finish and keeps the latest pending run. Migrations and deployments from different runs cannot overlap. To retry after a failure, dispatch **Production release** from the current `main` in the Actions tab.

Keep migrations compatible with the currently deployed app while the new deployment goes live. If a migration succeeds and deployment fails, the database retains the migration and the current app keeps serving. After release, verify the public blog, private sign-in, invitation signup, and password recovery on the production origin.
