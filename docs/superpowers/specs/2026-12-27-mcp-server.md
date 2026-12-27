# ZeitSafe MCP server design sketch

Dec 27, 2026 · @Brad Bates

## Summary

Build the MCP server as one new route inside the existing ZeitSafe app, at `https://zeitsafe.com/mcp`, written in TypeScript and deployed by the same GitHub Actions run that ships the site today.

- **Sign-in:** Supabase Auth’s built-in OAuth 2.1 server (beta) signs Claude in as an existing ZeitSafe member. The token it issues is a normal Supabase JWT with an extra `client_id` claim, so every current row-level security policy applies unchanged.
- **Tools:** eleven small tools. Seven read (categories, tags, search, items, entries), three write (create an entry, append to an entry, add tags), and one optional tool adds a link. There is no delete tool.
- **Plaud:** the ZeitSafe server never talks to Plaud. Claude reads the recording with Plaud’s own connector, writes the entry text, and passes ZeitSafe the text plus the recording’s id and start time so a repeat run can’t make a duplicate.
- **New database pieces:** one `journal_sources` table, one `add_journal_text` function that creates or appends in a single transaction, and restrictive policies that stop any OAuth token from deleting anything, even if it calls Supabase directly.

The repository I read is `tbbates/watch-inventory` at commit `88beb37` (Dec 26, markdown journal rendering). I changed nothing in it.

## Where it lives

Put the endpoint in the Next.js app as `app/mcp/route.ts`, next to the existing catch-all `app/[[...path]]/route.ts`. A specific route folder takes precedence over the optional catch-all, so nothing else moves. Vercel’s `mcp-handler` package (2.6.0, built on the MCP SDK v2) turns a tool list into a stateless Streamable HTTP handler that fits a Vercel function with no Redis or sessions.

New files:

- `app/mcp/route.ts`: the MCP handler, wrapped in `withMcpAuth` so every call carries a bearer token.
- `app/.well-known/oauth-protected-resource/route.ts`: tells Claude that `https://<project-ref>.supabase.co/auth/v1` is the authorization server (`protectedResourceHandler`).
- `lib/mcp/tools.ts`: the tool definitions, reusing the query patterns in `lib/collection.ts`.
- `lib/oauth.ts`: the consent page, served by the catch-all at `/oauth/consent`.
- `lib/http.ts`: one new helper, `databaseForToken(token)`, which builds a Supabase client from the bearer token in place of cookies.

```ts
// app/mcp/route.ts (sketch)
import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import { registerZeitSafeTools } from '../../lib/mcp/tools.ts';
import { verifyZeitSafeToken } from '../../lib/mcp/auth.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const handler = createMcpHandler((server) => registerZeitSafeTools(server), {
  serverInfo: { name: 'zeitsafe', version: '0.1.0' },
});

const authed = withMcpAuth(handler, verifyZeitSafeToken, { required: true });
export { authed as GET, authed as POST };
```

| Option | Fits ZeitSafe because | Costs |
| --- | --- | --- |
| Next.js route on Vercel (recommended) | Same repo, same deploy, same `@supabase/supabase-js` client and RLS, one origin for the metadata | AGENTS.md warns this Next.js version has breaking changes, so check route precedence and `.well-known` folders against its docs |
| Supabase Edge Function | Supabase’s own MCP Server block and `@supabase/server` handle the OAuth plumbing | Deno, a second deploy path, and code split from `lib/` |
| C# / .NET service | Matches the MCP servers you’ve built before; the C# MCP SDK supports HTTP | Vercel doesn’t run .NET, so it needs its own host, its own Supabase client and its own pipeline, for about 300 lines of code |

The C# route would be the most familiar to write, but the stack decides it here: the server is mostly Supabase queries under RLS, and the TypeScript app already has those.

## Auth

Supabase Auth acts as the OAuth server and ZeitSafe only adds a consent page, so no tokens or client secrets are stored in the app.

1. Claude calls `https://zeitsafe.com/mcp` with no token and gets a 401 whose `WWW-Authenticate` header points to the protected resource metadata.
2. That metadata names `https://<project-ref>.supabase.co/auth/v1`. Claude reads Supabase’s discovery document, registers itself (dynamic registration) or uses a pre-registered client, and starts an authorization code flow with PKCE.
3. Supabase sends your browser to `https://zeitsafe.com/oauth/consent?authorization_id=…`. If you aren’t signed in, the page sends you to `/sign-in` and back.
4. The consent page checks that you’re a ZeitSafe member, shows the client’s name, and calls `approveAuthorization` or `denyAuthorization`. Supabase then redirects to Claude with a code, and Claude trades it for an access token and a refresh token.
5. Every MCP call carries that access token. `verifyZeitSafeToken` checks it, then each tool runs through a Supabase client built from the same token, so Postgres sees `auth.uid()` and the email claim exactly as it does for the website.

```ts
// lib/oauth.ts, consent page handler (sketch)
export async function consentGet(db: Database, member: Member | null, url: URL) {
  const id = url.searchParams.get('authorization_id') ?? '';
  if (!member) return redirect(`/sign-in?next=${encodeURIComponent(url.pathname + url.search)}`);
  const { data, error } = await db.auth.oauth.getAuthorizationDetails(id);
  if (error || !data) throw new HttpError(404, 'This request has expired. Start again from Claude.');
  return html(page('Allow access', consentForm(id, data.client.name, member)));
}
// POST /oauth/consent: approveAuthorization(id) or denyAuthorization(id), then redirect to data.redirect_url
```

```ts
// lib/mcp/auth.ts (sketch)
export async function verifyZeitSafeToken(_req: Request, token?: string) {
  if (!token) return undefined;
  const db = databaseForToken(token);
  const { data, error } = await db.auth.getClaims(token); // JWKS check with asymmetric keys
  const claims = data?.claims;
  if (error || !claims?.sub || claims.aud !== 'authenticated' || !claims.client_id) return undefined;
  const member = await currentMember(db); // members row, same as the site
  if (!member) return undefined;
  return { token, clientId: String(claims.client_id), scopes: [], extra: { member } };
}
```

Points to settle in Supabase:

- **Signing keys:** switch the project to asymmetric JWT signing keys if it still uses the shared secret. Supabase recommends this for OAuth, and it lets the MCP route verify tokens locally.
- **Authorization path:** set it to `/oauth/consent`; Supabase joins it to the Site URL, which the README already sets to `APP_ORIGIN`.
- **Sign-in return:** `lib/auth.ts` always sends you to `/` after sign-in today. It needs a `next` parameter, limited to same-origin paths, so the consent page can resume.
- **Registration:** dynamic registration is simplest with Claude but lets any client register. Since only members can approve, and the restrictive policies below limit what any token can do, I’d turn it on and review registered clients now and then.
- **Scopes:** Supabase doesn’t support custom scopes yet, so a token is as powerful as a browser session. The `client_id` claim is the handle the database uses to narrow it.

## Tools

Eleven tools cover the Plaud job and give Claude a read view of the collection. Every result includes the item’s ZeitSafe link, `https://zeitsafe.com/c/<category_id>/<item_id>#journal`, so Claude can hand it back to you.

| Tool | Input | Returns | Kind |
| --- | --- | --- | --- |
| `list_categories` | none | id, name, your role (owner, editor, viewer) | read |
| `find_items` | `query`, optional `category_id`, `limit` (max 25) | item id, category, title, manufacturer, model, reference, tags, link; optional `tags` filter | read |
| `get_item` | `item_id` | title, field values, tags, journal entry count, newest 3 entries | read |
| `list_journal_entries` | `item_id`, `limit`, optional `before` date | entry id, date, author, first 300 characters, sources | read |
| `read_journal_entry` | `entry_id` | full markdown body, sources (with `also_filed_on`), attached links and files | read |
| `create_journal_entry` | `item_id`, `body` (markdown, max 12,000 characters), optional `source`, optional `entry_date` | entry id, link, `created` true or false | write |
| `append_to_journal_entry` | `entry_id`, `text`, optional `source` | entry id, link, `appended` true or false, new length | write |
| `add_journal_link` (optional) | `entry_id`, `url`, `label` | attachment id | write |

`source` has the same shape on both write tools, built from what Plaud’s `list_files` and `get_file` return:

```ts
const source = z.object({
  kind: z.literal('plaud'),
  recording_id: z.string().max(64),         // Plaud file id, such as f_… or of_…
  recorded_at: z.string().datetime(),       // Plaud start_at
  duration_ms: z.number().int().optional(), // Plaud duration
  title: z.string().max(255).optional(),    // recording name, shown in ZeitSafe as the source label
}).optional();
```

How the tools behave:

- **Search:** `find_items` matches `items.title` and the text field values with `ilike`, across only the categories RLS lets you see. Two or more matches come back as a list, and Claude asks which one you mean.
- **12,000 characters:** that is the limit the journal form enforces in `lib/collection.ts`. A longer entry would save through MCP but then fail when you edit it on the site, so both write tools reject it, and append checks the combined length.
- **Entry date:** `entry_date` sets `created_at` so an entry about last Saturday’s recording sorts on Saturday. The current insert grant already allows that column. Leave it out and the entry is dated now.
- **Annotations:** reads are marked `readOnlyHint`; both writes are marked `destructiveHint: false` and `idempotentHint: true`, which is true once `source` is given.
- **Author:** entries keep the existing defaults, so `author_id` and `author_email` are yours, the same as typing the entry on the site.

### Tags and search

Three more tools ride on the tags and site search that the app gains in its own step, before the MCP work. The tools call the same database function the site’s search box uses, so results always match what you’d see on the site.

| Tool | Input | Returns | Kind |
| --- | --- | --- | --- |
| `list_tags` | optional `category_id` | tag name and how many of your visible items carry it | read |
| `search_collection` | `query`, optional `kinds` (item, journal, tag), `category_id`, `limit` (max 25) | kind, item, entry id if a journal hit, category, a short snippet with the match, link | read |
| `add_item_tags` | `item_id`, `tags` (up to 10 names) | the item’s tags after the change, and which were new | write |

- **One search function:** `search_collection(q, kinds, category_id, max)` is a `security invoker` SQL function over item titles, text field values, journal bodies and tag names, using full-text search plus trigram matching so partial references like “311.30” still hit. Because it runs as the caller, RLS hides anything in categories you can’t see. `find_items` becomes a thin wrapper that asks it for items only.
- **Plaud flow:** step 3 of the flow uses `search_collection` when “the Speedmaster” doesn’t match a title, for example when you call a watch by a nickname kept in a tag or mentioned in an older entry.
- **Tag writes allowed, removals not:** Claude may add tags, so “tag it as serviced” works from a recording. It can’t rename or remove a tag. The restrictive OAuth policies allow insert on `tags` and `item_tags`, and keep update and delete blocked, which matches the no-deletes rule for everything else.
- **Idempotent:** `add_item_tags` matches names case-insensitively and inserts with `on conflict do nothing`, so a repeat call changes nothing.
- **Order:** the tags and search migration must ship before the MCP migration, because the OAuth policies name the `tags` and `item_tags` tables.

## Plaud to journal, end to end

A request like “turn this morning’s Plaud recording into a journal entry for the Speedmaster” runs in seven steps, with both connectors attached to the same Claude chat.

1. **Find the recording (Plaud):** `list_files` with today’s date. If more than one recording fits, Claude names them by title and time and asks.
2. **Read it (Plaud):** `get_note` for Plaud’s summary, and `get_transcript` with `block: transaction_polish` for the cleaned transcript when the summary is thin. `mark_memo` adds any moments you flagged with the device’s button.
3. **Find the item (ZeitSafe):** `find_items` with `query: "Speedmaster"`. One match goes ahead; several come back as a question.
4. **Choose create or append (ZeitSafe):** for “add to” requests, `list_journal_entries` shows recent entries and Claude picks the one you named, or asks.
5. **Write the text (Claude):** an entry in your voice, in markdown, under 12,000 characters, with the recording’s date in the first line. Claude shows you the draft first unless you’ve said to just write it.
6. **Save (ZeitSafe):** `create_journal_entry` or `append_to_journal_entry`, with `source` set to the Plaud recording id and start time.
7. **Confirm:** Claude replies with the entry’s link. If the same recording was already used for that item, the tool returns the existing entry with `created: false` and Claude says so, with no second copy.

Two things stay out of ZeitSafe by design: Plaud’s audio, and the raw transcript. The entry holds Claude’s write-up, and the source row holds the recording id, so you can go back to Plaud for the full recording.

## One recording, several watches

I recommend one entry per watch by default, each holding only what the recording says about that watch. That way each watch’s journal stays complete on its own.

| Approach | You get | You give up |
| --- | --- | --- |
| One entry per watch (default) | Each watch’s journal shows what was said about it, dated to the recording | A few short entries from one recording |
| One entry on a main watch | One entry to read, with the other watches named and linked | The other watches’ journals don’t show it, so it’s easy to lose later |

How Claude handles it:

1. **Spot the watches:** after reading the recording, Claude runs `find_items` for each watch mentioned and lists the matches back to you, so you can drop or correct any.
2. **Split the text:** each entry covers only that watch. A line at the end names the others from the same recording, as links to their ZeitSafe pages, for example “Also discussed: [Submariner](https://zeitsafe.com/c/…)”. Links need the full https address, since the site’s renderer drops anything else.
3. **Confirm, then save:** Claude shows all the drafts together. Once you say go, it calls `create_journal_entry` once per watch with the same `source`.
4. **Main-watch option:** if you say “put it all on the Speedmaster”, Claude writes one entry there and only mentions the others.

No schema change is needed. The `journal_sources` unique key is item plus recording, so one recording can feed one entry on each watch, and a rerun still can’t duplicate any of them. Two small additions make the group visible:

- **`read_journal_entry`:** its sources list gains `also_filed_on`, the other items you can see that use the same recording, found by `kind` and `ref`.
- **Partial reruns:** if a save fails partway, Claude reruns the whole set. Watches already saved come back with `created: false`, and only the missing ones are written.

## Safety

The database enforces the safety rules, not the MCP code. An OAuth access token works against Supabase’s REST API directly, so anything only the MCP route checked could be skipped by calling Supabase with the same token.

- **User scoping:** each tool uses a Supabase client built from the caller’s token, never the secret key. The existing `can_view` and `can_edit` policies decide what each person sees and writes, and a viewer’s write fails exactly as it does on the site.
- **No deletes:** there is no delete tool, and restrictive policies refuse delete for any token with a `client_id` claim, on every table and on storage. The same policies refuse insert and update outside the journal tables, so a Claude token can’t rename items, change sharing or edit the blog. Tags are the one exception: a token may add them but not rename or remove them.
- **Idempotent writes:** `journal_sources` has a unique key on item, source kind and recording id. Saving the same recording to the same item twice returns the first entry. A race between two calls ends with one rollback, and the retry finds the saved row.
- **Safe append:** the append is one SQL `update … set body = body || …`, so it never overwrites an edit you made on the site in between, and it refuses to grow an entry past 12,000 characters.
- **Untrusted text:** a transcript holds other people’s words. The tools store text and never act on it, and the site’s markdown renderer already escapes raw HTML, drops images and keeps only http, https and mailto links.
- **Logging:** log tool name, user id, client id and result. Leave entry bodies out of logs.

```sql
-- supabase/migrations/2026MMDD000000_mcp_journal.sql (sketch)
create table public.journal_sources (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.journal_entries (id) on delete cascade,
  item_id uuid not null references public.items (id) on delete cascade,
  kind text not null check (kind in ('plaud')),
  ref text not null check (length(ref) between 1 and 64),
  recorded_at timestamptz,
  title text check (length(title) <= 255),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (item_id, kind, ref)
);
revoke all on public.journal_sources from public, anon, authenticated;
grant select, insert on public.journal_sources to authenticated;
alter table public.journal_sources enable row level security;
create policy sources_view on public.journal_sources for select to authenticated
  using ((select watch_inventory_private.can_view(watch_inventory_private.item_category(item_id))));
create policy sources_create on public.journal_sources for insert to authenticated
  with check ((select watch_inventory_private.can_edit(watch_inventory_private.item_category(item_id)))
    and created_by = (select auth.uid())
    and exists (select 1 from public.journal_entries j where j.id = entry_id and j.item_id = journal_sources.item_id));

-- Create or append in one transaction, as the caller (RLS applies).
create function public.add_journal_text(p_item_id uuid, p_entry_id uuid, p_text text,
  p_kind text default null, p_ref text default null, p_recorded_at timestamptz default null,
  p_title text default null, p_entry_date timestamptz default null)
returns table (entry_id uuid, changed boolean)
language plpgsql security invoker set search_path = '' as $$
declare v_entry uuid;
begin
  if p_kind is not null then
    select s.entry_id into v_entry from public.journal_sources s
      where s.item_id = p_item_id and s.kind = p_kind and s.ref = p_ref;
    if found then return query select v_entry, false; return; end if;
  end if;
  if p_entry_id is null then
    if length(p_text) > 12000 then raise exception 'Entry is too long' using errcode = '22001'; end if;
    insert into public.journal_entries (item_id, body, created_at)
      values (p_item_id, p_text, coalesce(p_entry_date, now())) returning id into v_entry;
  else
    update public.journal_entries set body = body || E'\n\n' || p_text
      where id = p_entry_id and item_id = p_item_id and length(body) + 2 + length(p_text) <= 12000
      returning id into v_entry;
    if v_entry is null then raise exception 'Entry not found or too long' using errcode = 'P0002'; end if;
  end if;
  if p_kind is not null then
    insert into public.journal_sources (entry_id, item_id, kind, ref, recorded_at, title)
      values (v_entry, p_item_id, p_kind, p_ref, p_recorded_at, p_title);
  end if;
  return query select v_entry, true;
end $$;
revoke all on function public.add_journal_text from public, anon;
grant execute on function public.add_journal_text to authenticated;

-- Tokens issued to OAuth clients carry client_id: no deletes anywhere, writes only to the journal.
do $$
declare t text;
begin
  foreach t in array array['items','item_values','item_photos','categories','category_fields',
    'members','member_categories','collection_invites','invite_categories','blog_posts',
    'attachments','journal_entries','journal_sources','tags','item_tags'] loop
    execute format('create policy oauth_no_delete on public.%I as restrictive for delete to authenticated
      using ((select auth.jwt() ->> ''client_id'') is null)', t);
    if t not in ('journal_entries','journal_sources','attachments','tags','item_tags') then
      execute format('create policy oauth_no_insert on public.%I as restrictive for insert to authenticated
        with check ((select auth.jwt() ->> ''client_id'') is null)', t);
      execute format('create policy oauth_no_update on public.%I as restrictive for update to authenticated
        using ((select auth.jwt() ->> ''client_id'') is null)', t);
    end if;
  end loop;
end $$;
-- Tags: OAuth tokens may add, never rename.
create policy oauth_no_update on public.tags as restrictive for update to authenticated
  using ((select auth.jwt() ->> 'client_id') is null);
create policy oauth_no_object_writes on storage.objects as restrictive for delete to authenticated
  using ((select auth.jwt() ->> 'client_id') is null);
```

Check the table list against the live schema before merging; a name that doesn’t exist makes the migration fail, which is the safe way round.

## Build plan

Six steps, all on a branch with a pull request, because every push to `main` deploys to zeitsafe.com and runs migrations.

1. **Supabase setup:** in a development project or the local stack, move to asymmetric signing keys, turn on the OAuth 2.1 server with authorization path `/oauth/consent`, and decide on dynamic registration. Mirror it in `supabase/config.jsonc` under `auth.oauth_server`.
2. **Migration:** add `journal_sources`, `add_journal_text` and the restrictive OAuth policies. Extend `supabase/tests/permissions.test.sql` with a token that carries `client_id` and prove that deletes and item edits fail while journal writes succeed. Everything is additive, so the deployed app keeps working while the release goes out.
3. **Consent page:** `lib/oauth.ts`, the `/oauth/consent` GET and POST routes in the catch-all, and a same-origin `next` parameter on sign-in.
4. **MCP route:** add `mcp-handler`, `@modelcontextprotocol/server` and `zod` 4; write `app/mcp/route.ts`, the `.well-known` metadata route, `lib/mcp/auth.ts` and `lib/mcp/tools.ts`. Unit-test the input schemas and the 12,000-character checks in `test/`.
5. **Try it:** run the MCP Inspector against a Vercel preview pointed at the development Supabase, then add it to Claude as a custom connector with the preview’s `/mcp` URL and run the Plaud flow on a test item.
6. **Release:** merge, confirm the production Supabase settings match step 1, add `https://zeitsafe.com/mcp` as a connector, and connect it beside Plaud.

Later, if wanted: store the full Plaud transcript as a file attachment on the entry, and a `list_recent_sources` tool so Claude can tell which recordings are already filed.

## Open questions

- [ ] **Summary or transcript:** this sketch saves Claude’s write-up, not the raw transcript. A two-hour meeting runs far past 12,000 characters. Is a write-up what you want in the journal?
- [ ] **Entry date:** should a Plaud entry be dated when it was recorded or when it was saved?
- [ ] **Who connects:** owner only, or editors too? RLS already handles both; the consent page could limit it to the owner.
- [ ] **Registration style:** the MCP spec dated 2026-07-28 prefers client ID metadata documents over dynamic registration. I didn’t find either in Supabase’s docs beyond dynamic registration, so check what Supabase and Claude support when you build.

What I couldn’t check:

- I read the code and migrations only. I didn’t look at the live Supabase project, so I don’t know whether it already uses asymmetric signing keys or has the OAuth server on.
- Supabase’s OAuth 2.1 server is labeled beta in its docs.
- The code above is a sketch I haven’t compiled or run, including the `mcp-handler` 2.6.0 wiring and route precedence in this Next.js 16 version.

Sources: [Supabase MCP authentication](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication), [Supabase OAuth 2.1 server setup](https://supabase.com/docs/guides/auth/oauth-server/getting-started), [Supabase OAuth flows](https://supabase.com/docs/guides/auth/oauth-server/oauth-flows), `mcp-handler` 2.6.0 README on npm.
