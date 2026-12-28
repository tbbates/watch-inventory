# Production setup

This guide connects the code in `tbbates/watch-inventory` to one Supabase project and one Vercel project. The repository's [production workflow](.github/workflows/production.yml) runs on pushes to `main` and can also be started manually. It builds the app, applies the Supabase migration, and deploys the built app to Vercel. Pull requests run the checks in [CI](.github/workflows/ci.yml).

## 1. Create the Supabase project

1. Sign in at [Supabase](https://supabase.com/dashboard) and create a project named `watch-inventory`. Choose a region and save the **database password** in a password manager.
2. Copy the **project reference** from the dashboard URL. It is the 20-character value after `/project/`. The workflow uses it as `SUPABASE_PROJECT_REF`.
3. In the project dashboard, open **Settings → API Keys**. Copy the **Project URL** and a **publishable key**. These become `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` in Vercel. The application uses the publishable key with Supabase row access policies. Do not put a service-role key in Vercel or GitHub for this app. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys)
4. In your Supabase account settings, create an **access token** that can manage this project. Save it for the GitHub environment as `SUPABASE_ACCESS_TOKEN`. The workflow also needs the database password from step 1 as `SUPABASE_DB_PASSWORD`. The workflow passes the reference to `supabase db push --remote=<ref> --yes`, so a local `supabase link` is unnecessary. [Supabase CLI targets](https://supabase.com/docs/guides/local-development/local-and-hosted-projects)

The migration at [supabase/migrations/20261206000000_watch_inventory.sql](supabase/migrations/20261206000000_watch_inventory.sql) creates the collection tables, role policies, public blog view, and private photo buckets. The first deployment applies it. Create the owner's membership after that deployment.

## 2. Create the Vercel project

From the repository root, sign in to Vercel and link this directory. `vercel link` can create the project if it does not exist. The workflow uses Vercel CLI deployments, so set up one project for this repository and use GitHub Actions as the release trigger. [Vercel CLI project setup](https://vercel.com/docs/projects/deploy-from-cli)

```sh
cd /Users/brad/Projects/WatchInventory
npx vercel login
npx vercel link
```

Choose your account or team and name the project `watch-inventory`. In **Project → Settings → General**, use the Next.js framework, the repository root as the root directory, Node.js **24.x**, and `npm ci` as the install command. Copy the **Project ID** and the account or **Team ID**. The local `.vercel/project.json` created by `vercel link` also contains `projectId` and `orgId`. Keep `.vercel/` local. [Vercel project settings](https://vercel.com/docs/project-configuration/general-settings)

Choose the canonical public URL before configuring authentication. You can use the project's `*.vercel.app` production domain or a custom domain. Use its HTTPS origin, without a trailing slash, consistently below. If the domain changes later, update both Vercel's `APP_ORIGIN` and Supabase's Site URL and redirect URLs, then redeploy.

In **Project → Settings → Environment Variables**, add these to the **Production** environment:

| Name | Value |
| --- | --- |
| `SUPABASE_URL` | The Supabase Project URL, such as `https://<ref>.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | The publishable key from the same Supabase project |
| `APP_ORIGIN` | The canonical HTTPS origin, such as `https://watch-inventory.vercel.app` |
| `AI_KEYS_SECRET` | 32 random bytes, base64, for encrypting members' AI provider keys. Generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Changing it means members must save their keys again. |
| `DISCORD_SERVER_ID` | Your Discord server ID when discussion is ready |
| `DISCORD_DEFAULT_CHANNEL_ID` | Your default discussion channel ID when discussion is ready |
| `DISCORD_INVITE_URL` | Optional public Discord invite URL |

The first three values are needed for the app. Discord discussion appears on a published post only when discussion is enabled on that post and valid server and channel IDs are configured. Create a Vercel **access token** in account settings for `VERCEL_TOKEN`. Store the account or Team ID as `VERCEL_ORG_ID` and the Project ID as `VERCEL_PROJECT_ID` in GitHub. [Vercel GitHub Actions](https://vercel.com/kb/guide/how-can-i-use-github-actions-with-vercel)

## 3. Configure Supabase email authentication

In the Supabase project dashboard:

1. Open **Authentication → Providers → Email**. Enable email/password sign-in and **Confirm email**.
2. Open **Authentication → URL Configuration**. Set **Site URL** to the exact `APP_ORIGIN` value. Add `https://<your-domain>/auth/confirm` and `https://<your-domain>/auth/confirm?recovery=1` to the redirect allow list.
3. Open **Authentication → Email Templates → Confirm sign up**. Use this link in the message:

   ```html
   <a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=email">Confirm your email</a>
   ```

4. Open **Authentication → Email Templates → Reset password**. Use this link:

   ```html
   <a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&amp;type=recovery">Reset your password</a>
   ```

5. Configure **Authentication → SMTP Settings** with an SMTP provider and a verified sending domain. Send a confirmation and password reset email to a test address before inviting other users. Supabase's default mail sender is restricted to project team addresses. [Supabase email templates](https://supabase.com/docs/guides/auth/auth-email-templates), [redirect URLs](https://supabase.com/docs/guides/auth/redirect-urls), [custom SMTP](https://supabase.com/docs/guides/auth/auth-smtp)

## 4. Configure the GitHub `production` environment

Open [the repository settings](https://github.com/tbbates/watch-inventory/settings/environments), select **Environments → New environment**, and create `production`. Set its deployment branch policy to `main`. Add the following **environment variable** and **environment secrets** under this environment. The names must match exactly. [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

| Kind | Name | Source |
| --- | --- | --- |
| Variable | `SUPABASE_PROJECT_REF` | Supabase project reference |
| Secret | `SUPABASE_ACCESS_TOKEN` | Supabase account access token |
| Secret | `SUPABASE_DB_PASSWORD` | Supabase database password |
| Secret | `VERCEL_TOKEN` | Vercel access token |
| Secret | `VERCEL_ORG_ID` | Vercel account or Team ID |
| Secret | `VERCEL_PROJECT_ID` | Vercel Project ID |

Keep these values in the environment settings. The workflow reads `SUPABASE_PROJECT_REF` from GitHub `vars` and the other five from `secrets`. If the repository is private, GitHub requires an eligible plan for environment secrets and deployment branch rules. Check that the `production` environment exposes the configured values before starting a release. [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)

## 5. Release the application

Open **Actions → Production release → Run workflow** in GitHub and select `main`. The earlier push may have produced a failed run because production settings were not configured yet. A manual run from the current `main` starts a new release. The `checks` job runs the Node.js 24 typecheck, tests, and build. The `release` job checks its configuration, pulls Vercel settings, builds the production output, applies pending Supabase migrations, and deploys that output. Wait for both jobs to finish and copy the Vercel production URL from the deployment result. [Vercel GitHub Actions](https://vercel.com/kb/guide/how-can-i-use-github-actions-with-vercel)

Check `https://<your-domain>/health`. A JSON response containing `"status":"ok"` confirms that the Next.js deployment responds. The database and authentication still need the checks in the next section.

## 6. Bootstrap the owner

After the migration succeeds, open `https://<your-domain>/accept-invite` and sign up with the email that will own the collection. Confirm the email. In **Supabase → Authentication → Users**, copy this user's UUID. Open **Supabase → SQL Editor** and run the following with that UUID substituted. Check that it returns one row with your email and `owner` role.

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

Sign in again. In **Sharing**, create an invitation for each person's email and select **Viewer** or **Editor**. Share the app's `/accept-invite` URL with them. Each person signs up and confirms the invited email address. The app grants the selected access after confirmation.

## 7. Verify production

- Sign in as the owner and add a watch with a photo and journal entry. Check the gallery and table filters.
- Invite a viewer and an editor. Check that the viewer can browse, the editor can edit, and only the owner can manage sharing and export the collection.
- Sign out and confirm the collection and watch photo URLs are inaccessible.
- Publish a blog post with an image and confirm the public page opens while a draft remains private.
- Request a password reset and complete it using a delivered email.
- If Discord is configured, enable discussion on a published post and open its **Discussion** section.

The local `.envrc` contains Git SSH configuration. Keep it out of Git along with `.env.local`, Vercel tokens, and Supabase secrets. See [README.md](README.md) for local development commands.
