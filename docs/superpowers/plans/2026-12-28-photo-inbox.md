# Photo Inbox and Chat Filing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private photo inbox per member (web upload, Android share, chat URL import) whose photos move to item photos, journal entries, item attachments or a blog image; plus connector tools to add owned watches and file inbox photos from a Claude chat.

**Architecture:** New `photo-inbox` bucket and `inbox_photos` table with own-row RLS. `lib/photo-fetch.ts` downloads public images safely. `lib/inbox.ts` holds inbox storage, moves (copy to the destination bucket, write the destination row, delete the inbox copy) and the `/photos` page handlers. The connector gets five tools in `lib/mcp/tools.ts`. Android shares go through a service worker that caches the files so the Photos page uploads them straight to storage (Vercel caps request bodies at 4.5 MB).

**Tech Stack:** Next.js 16 route handler, htmx 2, Supabase Postgres/RLS/Storage (`storage-js` 2.120 `copy` with `destinationBucket`), `node:https`, `node:net` `BlockList`, zod 4, `@modelcontextprotocol/server`, `node --test`, pgTAP-style SQL tests.

**Spec:** `docs/superpowers/specs/2026-12-28-mcp-add-owned-design.md`.

## Global Constraints

- Never run `git commit`, `git add`, `git stash` or `git push`. Each task ends by proposing a commit message. The user commits.
- Supabase CLI: prefix with `DOCKER_HOST=unix:///var/folders/gc/rxmbjjsj6714psytcrsgg0j40000gn/T/podman/podman-machine-default-api.sock` and use `/opt/homebrew/bin/supabase`. The stack is running; `db reset`, `migration up` and `test db` are fine; never start or stop it.
- Image types everywhere: `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `image/gif`. 20 MB per file (20971520 bytes).
- Inbox paths: `{user_id}/{uuid}.{ext}` (thumbnails use the same shape).
- Destinations: item photos `watch-photos/{item_id}/{uuid}.{ext}`; attachments `attachments/i/{item_id}/{uuid}`; blog `blog-photos/{post_id}/{uuid}.{ext}`.
- Chat previews: the thumbnail, else the original when it is 200 KB or smaller, else none. At most 10 photos per `list_inbox_photos` call (keeps responses under Vercel's 4.5 MB).
- Connector sign-ins: storage inserts allowed in `watch-photos`, `attachments`, `photo-inbox`, `blog-photos`; storage deletes only in `photo-inbox`; every other `oauth_no_*` stays.
- No new CSS. No network calls in tests. Comments short, English, no AI fingerprints.

**Changes from the spec:**
- Moves copy then delete (not storage `move`): `copy` needs select on the source and insert on the destination, which the RLS rules give; `move` would need update rights the connector doesn't have.
- Preview cap 200 KB and list limit 10 (spec said 1 MB and 20), for the 4.5 MB response cap.
- Thumbnails don't use a `.thumb` suffix; they are ordinary inbox paths.
- `set_blog_image` is used by moves only; the existing blog upload is unchanged.
- On the web, "Journal entry" creates a new entry (with optional text) for the moved photos; chat can target any existing entry.
- A connector move into a blog post leaves the previous image file in storage (connectors can't delete there).

---

## File Structure

- Create `supabase/migrations/20261228050000_photo_inbox.sql`, `supabase/tests/inbox.test.sql`.
- Modify `supabase/tests/oauth.test.sql`.
- Create `lib/photo-fetch.ts`, `test/photo-fetch.test.ts`.
- Create `lib/inbox.ts`, `test/inbox.test.ts`.
- Modify `lib/media.ts` (inbox images), `lib/views.ts` (Photos page, nav, export `photoUpload`, privacy), `app/[[...path]]/route.ts`, `public/site.js`, `public/manifest.webmanifest`.
- Create `public/sw.js`.
- Modify `lib/mcp/tools.ts`, `test/mcp.test.ts`.

---

### Task 1: Inbox table, bucket and connector rules

**Files:**
- Create: `supabase/migrations/20261228050000_photo_inbox.sql`
- Create: `supabase/tests/inbox.test.sql`
- Modify: `supabase/tests/oauth.test.sql`

**Interfaces:**
- Produces: bucket `photo-inbox`; table `public.inbox_photos (id, user_id, path, filename, thumb_path, size, created_at)`; function `public.set_blog_image(p_post uuid, p_path text) returns text` (previous path).

- [ ] **Step 1: Write the inbox test**

Create `supabase/tests/inbox.test.sql`:

```sql
-- Each member's photo inbox is private to them, the owner included. Rolled back.
begin;

create function pg_temp.check(passed boolean, description text)
returns void language plpgsql as $$
begin
  if passed is distinct from true then
    raise exception 'Inbox test failed: %', description;
  end if;
end;
$$;

create function pg_temp.fails(statement text, description text)
returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected failure: %', description;
exception when others then
  if sqlerrm like 'Expected failure:%' then raise; end if;
end;
$$;

create function pg_temp.sign_in(user_id uuid, email text)
returns void language sql as $$
  select set_config('request.jwt.claims',
    jsonb_build_object('sub', user_id, 'email', email, 'role', 'authenticated', 'aal', 'aal2')::text, true);
$$;

insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', now()),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', now());
insert into public.members (user_id, email, role) values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.test', 'owner'),
  ('00000000-0000-0000-0000-000000000002', 'member@example.test', 'member');

set local role authenticated;

-- Member adds a photo to their own inbox.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg');
insert into public.inbox_photos (path, filename, size)
  values ('00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg', 'dial.jpg', 1000);
select pg_temp.check((select user_id = '00000000-0000-0000-0000-000000000002' from public.inbox_photos), 'row defaults to the member');
update public.inbox_photos set thumb_path = '00000000-0000-0000-0000-000000000002/b0000000-0000-0000-0000-0000000000b1.webp';
select pg_temp.check((select thumb_path is not null from public.inbox_photos), 'member sets a thumbnail');
select pg_temp.fails($q$insert into public.inbox_photos (path, filename, size)
  values ('00000000-0000-0000-0000-000000000001/x.jpg', 'x.jpg', 1)$q$, 'row pointing into another folder');
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000001/x.jpg')$q$, 'file in another member''s folder');
select pg_temp.fails($q$insert into public.inbox_photos (user_id, path, filename, size)
  values ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000001/x.jpg', 'x.jpg', 1)$q$, 'choosing another user id');
select pg_temp.fails($q$update public.inbox_photos set filename = 'renamed.jpg'$q$, 'renaming is not granted');

-- Owner: sees no one else's inbox and can't remove it.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000001', 'owner@example.test');
select pg_temp.check(not exists (select from public.inbox_photos), 'owner cannot see a member inbox row');
select pg_temp.check(not exists (select from storage.objects where bucket_id = 'photo-inbox'), 'owner cannot see a member inbox file');
delete from public.inbox_photos;
delete from storage.objects where bucket_id = 'photo-inbox';

-- Member: still there, then removes it.
select pg_temp.sign_in('00000000-0000-0000-0000-000000000002', 'member@example.test');
select pg_temp.check((select count(*) = 1 from public.inbox_photos), 'owner delete did nothing');
select pg_temp.check((select count(*) = 1 from storage.objects where bucket_id = 'photo-inbox'), 'owner file delete did nothing');
delete from storage.objects where bucket_id = 'photo-inbox';
delete from public.inbox_photos;
select pg_temp.check(not exists (select from public.inbox_photos), 'member removes their photo');

select '1..1' as tap
union all select 'ok 1 - Photo inbox';
rollback;
```

- [ ] **Step 2: Extend the connector test**

In `supabase/tests/oauth.test.sql`:

a) After the `insert into public.service_records ...` setup statement (before `set local role authenticated;`), add:

```sql
insert into public.blog_posts (id, slug, title, body) values
  ('50000000-0000-0000-0000-000000000001', 'first', 'First post', 'Hello');
```

b) Before the line `-- No deletes anywhere, no edits outside the journal.`, add:

```sql
-- Inbox photos: added and removed by the member's own token.
insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg');
insert into public.inbox_photos (path, filename, size)
  values ('00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.jpg', 'dial.jpg', 1000);
insert into storage.objects (bucket_id, name)
  values ('photo-inbox', '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a2.jpg');
delete from storage.objects where name = '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a2.jpg';
select pg_temp.check(not exists (select from storage.objects where name like '%a2.jpg'), 'token removes its own inbox file');
-- Attachments may be uploaded for editable items only.
insert into storage.objects (bucket_id, name)
  values ('attachments', 'i/10000000-0000-0000-0000-0000000000a1/a0000000-0000-0000-0000-0000000000a3');
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('attachments', 'i/10000000-0000-0000-0000-0000000000b2/a0000000-0000-0000-0000-0000000000a4')$q$, 'attachment for a viewer item');
select pg_temp.fails($q$select public.set_blog_image('50000000-0000-0000-0000-000000000001',
  '50000000-0000-0000-0000-000000000001/a0000000-0000-0000-0000-0000000000a5.jpg')$q$, 'member sets a blog image');

```

c) In the survival checks after `reset role;` (the block ending with `'no upload outside watch-photos'`), replace

```sql
select pg_temp.check(not exists (select from storage.objects where bucket_id <> 'watch-photos'), 'no upload outside watch-photos');
```

with

```sql
select pg_temp.check(not exists (select from storage.objects where bucket_id not in ('watch-photos', 'photo-inbox', 'attachments')),
  'no upload outside watch-photos, the inbox and attachments');
select pg_temp.check((select count(*) = 1 from storage.objects where bucket_id = 'attachments'), 'attachment upload kept');
```

(The delete sweep `delete from storage.objects where true` runs as the member token before this, so the member's inbox file may be gone by then; nothing checks for it.)

d) In the approved-owner section, replace

```sql
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('blog-photos', '50000000-0000-0000-0000-000000000001/x.jpg')$q$, 'owner token uploads a blog photo');
```

with

```sql
insert into storage.objects (bucket_id, name)
  values ('blog-photos', '50000000-0000-0000-0000-000000000001/a0000000-0000-0000-0000-0000000000a6.jpg');
select pg_temp.check(public.set_blog_image('50000000-0000-0000-0000-000000000001',
  '50000000-0000-0000-0000-000000000001/a0000000-0000-0000-0000-0000000000a6.jpg') is null, 'approved owner sets a blog image');
select pg_temp.fails($q$select public.set_blog_image('50000000-0000-0000-0000-000000000001', 'elsewhere/x.jpg')$q$,
  'blog image outside the post folder');
select pg_temp.attempt($q$update public.blog_posts set title = 'Changed' where true$q$);
select pg_temp.fails($q$insert into storage.objects (bucket_id, name)
  values ('category-icons', 'a0000000-0000-0000-0000-000000000001/x.png')$q$, 'owner token uploads a category icon');
select pg_temp.attempt($q$delete from storage.objects where bucket_id = 'blog-photos'$q$);
```

and right after the existing `select pg_temp.check(not exists (select from public.tags where name = 'renamed'), 'tag not renamed');` add:

```sql
select pg_temp.check((select title = 'First post' and image_path like '%a6.jpg' from public.blog_posts), 'only the blog image changed');
select pg_temp.check((select count(*) = 1 from storage.objects where bucket_id = 'blog-photos'), 'blog photo not deleted by token');
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `supabase test db`
Expected: `inbox.test.sql` fails with `new row violates row-level security policy` or `relation "public.inbox_photos" does not exist`; `oauth.test.sql` fails on the `photo-inbox` insert. Other suites pass.

- [ ] **Step 4: Write the migration**

Create `supabase/migrations/20261228050000_photo_inbox.sql`:

```sql
-- Each member's private photo inbox, and connector rules for filing photos from it.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photo-inbox', 'photo-inbox', false, 20971520,
  array['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']);

create table public.inbox_photos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  path text not null unique,
  filename text not null check (length(filename) between 1 and 255),
  thumb_path text,
  size bigint not null check (size > 0 and size <= 20971520),
  created_at timestamptz not null default now(),
  check (path like (user_id::text || '/%')),
  check (thumb_path is null or thumb_path like (user_id::text || '/%'))
);
create index inbox_photos_user_created on public.inbox_photos (user_id, created_at desc);

revoke all on public.inbox_photos from public, anon, authenticated;
grant select, insert (path, filename, thumb_path, size), update (thumb_path), delete on public.inbox_photos to authenticated;
alter table public.inbox_photos enable row level security;
create policy inbox_photos_own on public.inbox_photos for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy inbox_objects_own on storage.objects for all to authenticated
  using (bucket_id = 'photo-inbox' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'photo-inbox' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Connectors may upload where photos get filed; the permissive policies still decide who.
drop policy oauth_no_object_insert on storage.objects;
create policy oauth_no_object_insert on storage.objects as restrictive for insert to authenticated
  with check ((select auth.jwt() ->> 'client_id') is null
    or bucket_id in ('watch-photos', 'attachments', 'photo-inbox', 'blog-photos'));
-- Moving out of the inbox deletes the inbox copy; nothing else may be deleted.
drop policy oauth_no_object_delete on storage.objects;
create policy oauth_no_object_delete on storage.objects as restrictive for delete to authenticated
  using ((select auth.jwt() ->> 'client_id') is null or bucket_id = 'photo-inbox');

-- The only blog change a connector can make: the post's image, owner only.
create function public.set_blog_image(p_post uuid, p_path text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_old text;
begin
  if not watch_inventory_private.is_owner() then
    raise exception 'Only the owner can set a blog image.' using errcode = '42501';
  end if;
  if p_path !~ ('^' || p_post::text || '/[0-9a-f-]{36}\.(jpg|png|webp|avif|gif)$') then
    raise exception 'That image does not belong to this post.' using errcode = '22023';
  end if;
  select image_path into v_old from public.blog_posts where id = p_post for update;
  if not found then
    raise exception 'No blog post with that id.' using errcode = 'P0002';
  end if;
  update public.blog_posts set image_path = p_path where id = p_post;
  return v_old;
end;
$$;
revoke all on function public.set_blog_image(uuid, text) from public, anon;
grant execute on function public.set_blog_image(uuid, text) to authenticated;
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `supabase migration up && supabase test db`
Expected: 8 of 8 suites pass.
If an inbox `storage.objects` insert fails on a missing column default (eg: `owner`), add the same columns the existing `oauth.test.sql` setup uses for its `storage.objects` insert; do not loosen a policy.

- [ ] **Step 6: Propose commit message (do not commit)**

```
feat(Photos): add private photo inbox storage

Per-member inbox table and bucket behind own-row RLS. Connector
sign-ins may upload where photos get filed and delete only inbox
files. set_blog_image lets the owner change a post image and nothing
else.
```

---

### Task 2: Safe image download

**Files:**
- Create: `lib/photo-fetch.ts`
- Test: `test/photo-fetch.test.ts`

**Interfaces:**
- Produces:
  - `type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif' | 'image/gif'`
  - `extensions: Record<ImageMime, string>` (`jpg`, `png`, `webp`, `avif`, `gif`)
  - `class FetchRefused extends Error` (message is user-facing)
  - `isPublicAddress(address: string): boolean`
  - `checkImageUrl(raw: string): URL` (throws `FetchRefused`)
  - `sniffImage(bytes: Uint8Array): ImageMime | null`
  - `filenameFromUrl(url: URL, mime: ImageMime): string`
  - `fetchImage(url: URL): Promise<{ bytes: Buffer; mime: ImageMime }>` (throws `FetchRefused`)

- [ ] **Step 1: Write the failing tests**

Create `test/photo-fetch.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

test('isPublicAddress refuses private, local and reserved ranges', async () => {
  const { isPublicAddress } = await import('../lib/photo-fetch.ts');
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) assert.equal(isPublicAddress(ip), true, ip);
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '64:ff9b::a00:1', 'not-an-ip']) assert.equal(isPublicAddress(ip), false, ip);
});

test('checkImageUrl allows plain https only', async () => {
  const { checkImageUrl, FetchRefused } = await import('../lib/photo-fetch.ts');
  assert.equal(checkImageUrl('https://example.com/a.jpg').hostname, 'example.com');
  assert.equal(checkImageUrl('https://example.com:443/a.jpg').port, '');
  for (const [raw, reason] of [
    ['http://example.com/a.jpg', /https/], ['https://example.com:8443/a.jpg', /port/], ['https://u:p@example.com/a.jpg', /password/],
    ['https://127.0.0.1/a.jpg', /not public/], ['https://[::1]/a.jpg', /not public/], ['nonsense', /valid/],
  ] as const) {
    assert.throws(() => checkImageUrl(raw), (e: unknown) => e instanceof FetchRefused && reason.test((e as Error).message), raw);
  }
});

test('sniffImage reads the type from the first bytes', async () => {
  const { sniffImage } = await import('../lib/photo-fetch.ts');
  const b = (...parts: (number[] | string)[]) => new Uint8Array(parts.flatMap((p) => typeof p === 'string' ? [...Buffer.from(p)] : p));
  assert.equal(sniffImage(b([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniffImage(b([0x89], 'PNG', [0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(sniffImage(b('GIF89a')), 'image/gif');
  assert.equal(sniffImage(b('RIFF', [0, 0, 0, 0], 'WEBP')), 'image/webp');
  assert.equal(sniffImage(b([0, 0, 0, 0x1c], 'ftypavif')), 'image/avif');
  assert.equal(sniffImage(b([0, 0, 0, 0x18], 'ftypheic')), null);
  assert.equal(sniffImage(b('<svg xmlns')), null);
  assert.equal(sniffImage(b([0xff])), null);
});

test('filenameFromUrl keeps a readable name with the right extension', async () => {
  const { filenameFromUrl } = await import('../lib/photo-fetch.ts');
  assert.equal(filenameFromUrl(new URL('https://x.test/img/Black%20Bay.jpg?w=1'), 'image/jpeg'), 'Black Bay.jpg');
  assert.equal(filenameFromUrl(new URL('https://x.test/img/photo'), 'image/webp'), 'photo.webp');
  assert.equal(filenameFromUrl(new URL('https://x.test/'), 'image/png'), 'photo.png');
  assert.equal(filenameFromUrl(new URL('https://x.test/a.png'), 'image/jpeg'), 'a.png.jpg');
  assert.ok(filenameFromUrl(new URL(`https://x.test/${'a'.repeat(400)}.jpg`), 'image/jpeg').length <= 255);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 4 new tests fail with `Cannot find module '.../lib/photo-fetch.ts'`.

- [ ] **Step 3: Write `lib/photo-fetch.ts`**

```ts
import { lookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif' | 'image/gif';
export const extensions: Record<ImageMime, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif', 'image/gif': 'gif',
};
const MAX = 20 * 1024 * 1024;

export class FetchRefused extends Error {}

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(net, bits, 'ipv6');

export function isPublicAddress(address: string) {
  if (/^::ffff:/i.test(address)) return false;
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return !blocked.check(address, 'ipv6');
  return false;
}

export function checkImageUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused('Not a valid URL.');
  }
  if (url.protocol !== 'https:') throw new FetchRefused('Only https addresses are allowed.');
  if (url.port !== '') throw new FetchRefused('Only the standard https port is allowed.');
  if (url.username || url.password) throw new FetchRefused('Addresses with a user name or password are not allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) throw new FetchRefused('That address is not public.');
  return url;
}

const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));

export function sniffImage(bytes: Uint8Array): ImageMime | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG') return 'image/png';
  if (ascii(bytes, 0, 6) === 'GIF87a' || ascii(bytes, 0, 6) === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(bytes, 4, 8) === 'ftyp' && ['avif', 'avis'].includes(ascii(bytes, 8, 12))) return 'image/avif';
  return null;
}

export function filenameFromUrl(url: URL, mime: ImageMime) {
  const ext = extensions[mime];
  let name = '';
  try {
    name = decodeURIComponent(url.pathname.split('/').pop() ?? '');
  } catch {
    name = '';
  }
  name = name.replace(/[\u0000-\u001f\\/]/g, '').trim().slice(0, 200) || 'photo';
  return name.toLowerCase().endsWith(`.${ext}`) || (ext === 'jpg' && /\.jpe?g$/i.test(name)) ? name : `${name}.${ext}`;
}

// Every resolved address must be public, and the socket connects to the address checked here.
function publicLookup(hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) {
  lookup(hostname, { all: true }, (error, addresses: LookupAddress[]) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) {
      return callback(new FetchRefused('That address is not public.'));
    }
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

export function fetchImage(url: URL): Promise<{ bytes: Buffer; mime: ImageMime }> {
  return new Promise((resolve, reject) => {
    const fail = (message: string) => reject(new FetchRefused(message));
    const req = request(url, {
      method: 'GET', timeout: 10_000, lookup: publicLookup as never,
      headers: { 'User-Agent': 'ZeitSafe-photo-import', Accept: 'image/*' },
    }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        return fail('That address redirects; use the final image address.');
      }
      if (res.statusCode !== 200) {
        res.resume();
        return fail(`The site answered ${res.statusCode}.`);
      }
      if (Number(res.headers['content-length'] ?? 0) > MAX) {
        res.destroy();
        return fail('Larger than 20 MB.');
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX) {
          res.destroy();
          fail('Larger than 20 MB.');
        } else chunks.push(chunk);
      });
      res.on('end', () => {
        if (size > MAX) return;
        const bytes = Buffer.concat(chunks);
        const mime = sniffImage(bytes);
        if (!mime) return fail("HEIC and other formats aren't supported; upload on the Photos page.");
        resolve({ bytes, mime });
      });
      res.on('error', () => fail('The download stopped.'));
    });
    const overall = setTimeout(() => req.destroy(new FetchRefused('Timed out after 10 seconds.')), 10_000);
    req.on('close', () => clearTimeout(overall));
    req.on('timeout', () => req.destroy(new FetchRefused('Timed out after 10 seconds.')));
    req.on('error', (error) => reject(error instanceof FetchRefused ? error : new FetchRefused("Couldn't download that image.")));
    req.end();
  });
}
```

`fetchImage` itself is not unit tested: it needs the network. Its parts are.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test && npm run check`
Expected: all pass, `tsc` clean. If `tsc` rejects the `lookup` option type, keep the `as never` cast on that one option only.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(Photos): download public images safely

https only, every resolved address must be public and is the one
connected to, no redirects, 10 second timeout, 20 MB cap, type read
from the file's first bytes.
```

---

### Task 3: Inbox storage and moves

**Files:**
- Create: `lib/inbox.ts`
- Test: `test/inbox.test.ts`

**Interfaces:**
- Consumes: `ImageMime`, `extensions` (Task 2); table and `set_blog_image` (Task 1); `canEdit`, `isImageName`, `uuid`, `value`, `InputError`, `photoPaths` (`lib/model.ts`); `ensure`, `HttpError` (`lib/http.ts`).
- Produces:
  - `INBOX = 'photo-inbox'`
  - `type InboxPhoto = { id: string; user_id: string; path: string; filename: string; thumb_path: string | null; size: number; created_at: string }`
  - `type MoveTarget = { kind: 'photos'; item_id: string } | { kind: 'attachment'; item_id: string } | { kind: 'journal'; item_id: string; entry_id: string } | { kind: 'blog'; post_id: string }`
  - `type MoveResult = { photo_id: string; moved: boolean; reason?: string; category_id?: string; item_id?: string; entry_id?: string; post_id?: string }`
  - `inboxPathPattern: RegExp`
  - `destination(target: MoveTarget, sourcePath: string, id: string): { bucket: string; path: string }`
  - `attachmentName(filename: string, sourcePath: string): string`
  - `listInbox(db, limit: number, before?: string): Promise<InboxPhoto[]>`
  - `saveToInbox(db, userId: string, bytes: Uint8Array, mime: ImageMime, filename: string): Promise<string>` (row id)
  - `moveInboxPhotos(db, member, ids: string[], target: MoveTarget): Promise<MoveResult[]>`
  - `deleteInboxPhotos(db, ids: string[]): Promise<number>`
  - `previewOf(db, photo: InboxPhoto): Promise<{ data: string; mimeType: string } | null>` (base64)

- [ ] **Step 1: Write the failing tests**

Create `test/inbox.test.ts`:

```ts
import assert from 'node:assert/strict';
import test from 'node:test';

const item = '10000000-0000-0000-0000-0000000000a1';
const src = '00000000-0000-0000-0000-000000000002/a0000000-0000-0000-0000-0000000000a1.webp';
const id = 'b0000000-0000-0000-0000-0000000000b1';

test('destination puts each target in its bucket and path shape', async () => {
  const { destination } = await import('../lib/inbox.ts');
  assert.deepEqual(destination({ kind: 'photos', item_id: item }, src, id), { bucket: 'watch-photos', path: `${item}/${id}.webp` });
  assert.deepEqual(destination({ kind: 'attachment', item_id: item }, src, id), { bucket: 'attachments', path: `i/${item}/${id}` });
  assert.deepEqual(destination({ kind: 'journal', item_id: item, entry_id: id }, src, id), { bucket: 'attachments', path: `i/${item}/${id}` });
  const post = '50000000-0000-0000-0000-000000000001';
  assert.deepEqual(destination({ kind: 'blog', post_id: post }, src, id), { bucket: 'blog-photos', path: `${post}/${id}.webp` });
});

test('attachmentName keeps an image extension so journals show the photo', async () => {
  const { attachmentName } = await import('../lib/inbox.ts');
  assert.equal(attachmentName('dial.webp', src), 'dial.webp');
  assert.equal(attachmentName('dial', src), 'dial.webp');
  assert.equal(attachmentName('dial.txt', src), 'dial.txt.webp');
});

test('inboxPathPattern accepts only member-folder image paths', async () => {
  const { inboxPathPattern } = await import('../lib/inbox.ts');
  assert.equal(inboxPathPattern.test(src), true);
  assert.equal(inboxPathPattern.test('../x.jpg'), false);
  assert.equal(inboxPathPattern.test(`${src}.svg`), false);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 3 new tests fail with `Cannot find module '.../lib/inbox.ts'`.

- [ ] **Step 3: Write `lib/inbox.ts`**

```ts
import { ensure, HttpError } from './http.ts';
import type { Database } from './http.ts';
import { canEdit, isImageName } from './model.ts';
import type { Member } from './model.ts';
import { extensions } from './photo-fetch.ts';
import type { ImageMime } from './photo-fetch.ts';

export const INBOX = 'photo-inbox';
export const inboxPathPattern = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|avif|gif)$/i;

export type InboxPhoto = { id: string; user_id: string; path: string; filename: string; thumb_path: string | null; size: number; created_at: string };
export type MoveTarget = { kind: 'photos'; item_id: string } | { kind: 'attachment'; item_id: string }
  | { kind: 'journal'; item_id: string; entry_id: string } | { kind: 'blog'; post_id: string };
export type MoveResult = { photo_id: string; moved: boolean; reason?: string; category_id?: string; item_id?: string; entry_id?: string; post_id?: string };

const extOf = (path: string) => path.slice(path.lastIndexOf('.') + 1).toLowerCase();

export function destination(target: MoveTarget, sourcePath: string, id: string) {
  const ext = extOf(sourcePath);
  if (target.kind === 'photos') return { bucket: 'watch-photos', path: `${target.item_id}/${id}.${ext}` };
  if (target.kind === 'blog') return { bucket: 'blog-photos', path: `${target.post_id}/${id}.${ext}` };
  return { bucket: 'attachments', path: `i/${target.item_id}/${id}` };
}

export const attachmentName = (filename: string, sourcePath: string) =>
  isImageName(filename) ? filename : `${filename}.${extOf(sourcePath)}`;

export async function listInbox(db: Database, limit: number, before?: string) {
  let query = db.from('inbox_photos').select('*').order('created_at', { ascending: false }).limit(limit);
  if (before) query = query.lt('created_at', before);
  return (ensure(await query) ?? []) as InboxPhoto[];
}

export async function saveToInbox(db: Database, userId: string, bytes: Uint8Array, mime: ImageMime, filename: string) {
  const path = `${userId}/${crypto.randomUUID()}.${extensions[mime]}`;
  ensure(await db.storage.from(INBOX).upload(path, bytes, { contentType: mime, upsert: false }));
  const result = await db.from('inbox_photos').insert({ path, filename: filename.slice(0, 255), size: bytes.length }).select('id').single();
  if (result.error) {
    await db.storage.from(INBOX).remove([path]);
    ensure(result);
  }
  return (result.data as { id: string }).id;
}

type Checked = { category_id?: string; item_id?: string; entry_id?: string; post_id?: string };

// Access to the target, checked once for the whole batch.
async function checkTarget(db: Database, member: Member, target: MoveTarget, count: number): Promise<Checked> {
  if (target.kind === 'blog') {
    if (member.role !== 'owner') throw new HttpError(403, 'Only the owner can set a blog image.');
    if (count !== 1) throw new HttpError(422, 'Choose one photo for a blog image.');
    const post = ensure(await db.from('blog_posts').select('id').eq('id', target.post_id).maybeSingle());
    if (!post) throw new HttpError(404, 'No blog post with that id.');
    return { post_id: target.post_id };
  }
  const item = ensure(await db.from('items').select('id, category_id').eq('id', target.item_id).maybeSingle()) as
    { id: string; category_id: string } | null;
  if (!item) throw new HttpError(404, 'No item with that id is visible to you.');
  if (!canEdit(member, item.category_id)) throw new HttpError(403, "You don't have edit access for that item.");
  if (target.kind === 'journal') {
    const entry = ensure(await db.from('journal_entries').select('id').eq('id', target.entry_id).eq('item_id', item.id).maybeSingle());
    if (!entry) throw new HttpError(404, 'That journal entry is not on this item.');
    return { category_id: item.category_id, item_id: item.id, entry_id: target.entry_id };
  }
  return { category_id: item.category_id, item_id: item.id };
}

async function copyOut(db: Database, from: string, to: { bucket: string; path: string }) {
  const { error } = await db.storage.from(INBOX).copy(from, to.path, { destinationBucket: to.bucket });
  if (error) throw new Error('copy failed');
}

async function moveOne(db: Database, photo: InboxPhoto, target: MoveTarget) {
  const dest = destination(target, photo.path, crypto.randomUUID());
  await copyOut(db, photo.path, dest);
  const copied = [dest.path];
  let thumb: string | null = null;
  try {
    if (target.kind === 'photos' && photo.thumb_path) {
      const t = destination(target, photo.thumb_path, crypto.randomUUID());
      await copyOut(db, photo.thumb_path, t);
      thumb = t.path;
      copied.push(t.path);
    }
    if (target.kind === 'photos') {
      ensure(await db.from('item_photos').insert({ item_id: target.item_id, path: dest.path, filename: photo.filename, thumb_path: thumb }));
    } else if (target.kind === 'blog') {
      const old = ensure(await db.rpc('set_blog_image', { p_post: target.post_id, p_path: dest.path })) as string | null;
      // ponytail: a connector can't delete in blog-photos, so its old image file stays.
      if (old) {
        const cleanup = await db.storage.from('blog-photos').remove([old]);
        if (cleanup.error) console.error('Could not remove the previous blog photo.');
      }
    } else {
      ensure(await db.from('attachments').insert({ item_id: target.item_id, entry_id: target.kind === 'journal' ? target.entry_id : null,
        path: dest.path, filename: attachmentName(photo.filename, photo.path) }));
    }
  } catch (error) {
    const cleanup = await db.storage.from(dest.bucket).remove(copied);
    if (cleanup.error) console.error('Could not remove a copied photo after a failed move.');
    throw error;
  }
  await db.storage.from(INBOX).remove([photo.path, ...(photo.thumb_path ? [photo.thumb_path] : [])]);
  ensure(await db.from('inbox_photos').delete().eq('id', photo.id));
}

export async function moveInboxPhotos(db: Database, member: Member, ids: string[], target: MoveTarget): Promise<MoveResult[]> {
  const checked = await checkTarget(db, member, target, ids.length);
  const photos = (ensure(await db.from('inbox_photos').select('*').in('id', ids)) ?? []) as InboxPhoto[];
  const results: MoveResult[] = [];
  for (const id of ids) {
    const photo = photos.find((p) => p.id === id);
    if (!photo) {
      results.push({ photo_id: id, moved: false, reason: 'Not in your inbox.' });
      continue;
    }
    try {
      await moveOne(db, photo, target);
      results.push({ photo_id: id, moved: true, ...checked });
    } catch (error) {
      console.error('Inbox move failed', (error as { code?: string }).code);
      results.push({ photo_id: id, moved: false, reason: error instanceof HttpError ? error.message : "Couldn't move it. Try again." });
    }
  }
  return results;
}

export async function deleteInboxPhotos(db: Database, ids: string[]) {
  const photos = (ensure(await db.from('inbox_photos').select('id, path, thumb_path').in('id', ids)) ?? []) as
    Pick<InboxPhoto, 'id' | 'path' | 'thumb_path'>[];
  if (!photos.length) return 0;
  ensure(await db.storage.from(INBOX).remove(photos.flatMap((p) => [p.path, ...(p.thumb_path ? [p.thumb_path] : [])])));
  ensure(await db.from('inbox_photos').delete().in('id', photos.map((p) => p.id)));
  return photos.length;
}

const PREVIEW_MAX = 200 * 1024;

export async function previewOf(db: Database, photo: InboxPhoto) {
  const path = photo.thumb_path ?? (photo.size <= PREVIEW_MAX ? photo.path : null);
  if (!path) return null;
  const { data, error } = await db.storage.from(INBOX).download(path);
  if (error || !data || data.size > PREVIEW_MAX) return null;
  const mimeType = data.type.split(';')[0];
  if (!Object.hasOwn(extensions, mimeType)) return null;
  return { data: Buffer.from(await data.arrayBuffer()).toString('base64'), mimeType };
}
```

`listInbox`, `saveToInbox`, `moveInboxPhotos`, `deleteInboxPhotos` and `previewOf` aren't unit tested: they need Supabase storage and there is no fake. Task 1 tests the rules they rely on; Task 7 checks them live.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test && npm run check`
Expected: all pass, `tsc` clean. If `tsc` rejects `copy(..., { destinationBucket })`, check `node_modules/@supabase/storage-js/dist/index.d.mts` for the `copy` options type and use its exact name; do not cast.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(Photos): move inbox photos to items, journals and posts

Copies each photo to its destination bucket, writes the destination
row, then removes the inbox copy. A failed row write removes the copy.
```

---

### Task 4: Photos page

**Files:**
- Modify: `lib/inbox.ts` (page handlers), `lib/views.ts`, `lib/media.ts`, `app/[[...path]]/route.ts`, `public/site.js`
- Test: `test/inbox.test.ts`

**Interfaces:**
- Consumes: Task 3.
- Produces:
  - `lib/inbox.ts`: `parseMoveForm(form: FormData): { ids: string[]; action: 'move' | 'delete'; to: string; item: string; note: string }`; `photosGet(db, member, url: URL): Promise<Response>`; `photosPost(db, member, action: string, form: FormData): Promise<Response>`.
  - `lib/views.ts`: `export function photoUpload` (was private); `inboxPage(photos: InboxPhoto[], items: { id: string; label: string }[], posts: { id: string; title: string }[] | null, message?: string): string`.
  - Routes: `GET /photos`, `POST /photos/upload` (stages `prepare`, `complete`, `thumb`), `POST /photos/move`, `GET /media/inbox/{id}[?thumb]`.

- [ ] **Step 1: Write the failing tests**

Append to `test/inbox.test.ts`:

```ts
test('parseMoveForm keeps unique uuids and reads the action', async () => {
  const { parseMoveForm } = await import('../lib/inbox.ts');
  const form = new FormData();
  for (const v of [id, id, 'nope', item]) form.append('photo', v);
  form.set('to', 'photos');
  form.set('item', item);
  assert.deepEqual(parseMoveForm(form), { ids: [id, item], action: 'move', to: 'photos', item, note: '' });
  form.set('action', 'delete');
  assert.equal(parseMoveForm(form).action, 'delete');
});

test('inboxPage lists photos, never another target than the ones given', async () => {
  const { inboxPage } = await import('../lib/views.ts');
  const photo = { id, user_id: 'u', path: src, filename: '<b>dial.jpg', thumb_path: null, size: 10, created_at: '2026-12-28T00:00:00Z' };
  const html = inboxPage([photo], [{ id: item, label: 'Watches: Speedmaster' }], null);
  assert.ok(html.includes('data-upload="/photos/upload"') && html.includes('data-thumbs'));
  assert.ok(html.includes(`value="${id}"`) && html.includes(`src="/media/inbox/${id}?thumb"`));
  assert.ok(html.includes(`data-make-thumb="${id}"`));
  assert.ok(html.includes('&lt;b&gt;dial.jpg') && !html.includes('<b>dial'));
  assert.ok(html.includes(`<option value="${item}">Watches: Speedmaster</option>`));
  assert.ok(!html.includes('blog:'));
  const owner = inboxPage([photo], [], [{ id: 'p1', title: 'First' }]);
  assert.ok(owner.includes('<option value="blog:p1">Blog image: First</option>'));
  assert.ok(inboxPage([], [], null).includes('No photos yet'));
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 2 new tests fail (`parseMoveForm is not a function`, `inboxPage is not a function`).

- [ ] **Step 3: View**

In `lib/views.ts`:

- Add to the type imports: `import type { InboxPhoto } from './inbox.ts';`
- Change `function photoUpload(` to `export function photoUpload(`.
- In `page()`, put `<a href="/photos">Photos</a>` right before `<a href="/report">Insurance report</a>` inside the Settings `<details>`.
- Add after `aiSettings`:

```ts
export function inboxPage(photos: InboxPhoto[], items: { id: string; label: string }[], posts: { id: string; title: string }[] | null, message?: string) {
  const figures = photos.map((p) => `<figure><label><input type="checkbox" name="photo" value="${p.id}">
    <img src="/media/inbox/${p.id}?thumb" alt="${e(p.filename)}" loading="lazy"${p.thumb_path ? '' : ` data-make-thumb="${p.id}"`}></label>
    <figcaption>${e(p.filename)}</figcaption></figure>`).join('');
  const itemOptions = items.map((i) => `<option value="${i.id}">${e(i.label)}</option>`).join('');
  const blogOptions = (posts ?? []).map((p) => `<option value="blog:${p.id}">Blog image: ${e(p.title)}</option>`).join('');
  const move = photos.length ? `<form method="post" action="/photos/move" id="inbox-move">
    <div class="detail-photos">${figures}</div>
    <label>Item <select name="item"><option value="">Choose an item</option>${itemOptions}</select></label>
    <label>Add as <select name="to"><option value="photos">Item photos</option><option value="journal">New journal entry</option>
      <option value="attachment">Item attachment</option>${blogOptions}</select></label>
    <label>Journal text <input name="note" maxlength="12000" placeholder="Optional, for a new journal entry"></label>
    <button class="button">Move selected</button>
    <button class="button secondary" name="action" value="delete" data-confirm="Delete the selected photos?">Delete selected</button></form>`
    : '<p>No photos yet. Photos you add here stay private to you until you move them.</p>';
  return `<div class="page-heading"><h1>Photos</h1></div>${message ? notice(message) : ''}
  <p>Add photos here, then move them to a watch, a journal entry or an attachment. Only you can see them.</p>
  ${photoUpload('/photos/upload', true)}${move}`;
}
```

- [ ] **Step 4: Page handlers**

Append to `lib/inbox.ts` (add imports: `import { html, noCache, redirect } from './http.ts';` merged into the existing http import, `import { InputError, uuid, value } from './model.ts';` merged into the model import, `import { inboxPage, page } from './views.ts';`):

```ts
export function parseMoveForm(form: FormData) {
  const ids = [...new Set(form.getAll('photo').filter((v): v is string => typeof v === 'string' && uuid(v)))].slice(0, 50);
  return { ids, action: (value(form, 'action', 10) === 'delete' ? 'delete' : 'move') as 'move' | 'delete',
    to: value(form, 'to', 60), item: value(form, 'item', 36), note: value(form, 'note', 12000) };
}

const back = (message: string) => redirect(`/photos?${new URLSearchParams({ message })}`);
const photoMimes = Object.keys(extensions);

async function editableItems(db: Database, member: Member) {
  const [items, categories] = await Promise.all([
    db.from('items').select('id, title, category_id').order('title'),
    db.from('categories').select('id, name').order('position'),
  ]);
  const names = new Map((ensure(categories) as { id: string; name: string }[]).map((c) => [c.id, c.name]));
  return (ensure(items) as { id: string; title: string; category_id: string }[])
    .filter((i) => canEdit(member, i.category_id))
    .map((i) => ({ id: i.id, label: `${names.get(i.category_id) ?? 'Item'}: ${i.title}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

// GET /photos
export async function photosGet(db: Database, member: Member, url: URL) {
  const [photos, items, posts] = await Promise.all([
    listInbox(db, 200),
    editableItems(db, member),
    member.role === 'owner' ? db.from('blog_posts').select('id, title').order('title') : Promise.resolve(null),
  ]);
  return html(page('Photos', inboxPage(photos, items, posts ? (ensure(posts) as { id: string; title: string }[]) : null,
    url.searchParams.get('message')?.slice(0, 240)), member, true));
}

// POST /photos/upload (prepare, complete, thumb) and /photos/move
export async function photosPost(db: Database, member: Member, action: string, form: FormData) {
  const bucket = db.storage.from(INBOX);
  if (action === 'upload') {
    const stage = value(form, 'stage');
    if (stage === 'prepare') {
      const mime = value(form, 'mime');
      const size = Number(value(form, 'size'));
      if (!photoMimes.includes(mime) || !Number.isInteger(size) || size <= 0 || size > 20 * 1024 * 1024) {
        throw new InputError('Choose a JPEG, PNG, WebP, AVIF or GIF image up to 20 MB.');
      }
      const path = `${member.user_id}/${crypto.randomUUID()}.${extensions[mime as ImageMime]}`;
      const signed = ensure(await bucket.createSignedUploadUrl(path));
      return Response.json({ path, url: signed!.signedUrl }, { headers: noCache });
    }
    const mine = (p: string) => inboxPathPattern.test(p) && p.startsWith(`${member.user_id}/`);
    if (stage === 'thumb') {
      const id = value(form, 'id', 36);
      const thumb = value(form, 'thumb_path');
      if (!uuid(id) || !mine(thumb) || !ensure(await bucket.info(thumb))) throw new InputError('This thumbnail is not in your inbox.');
      ensure(await db.from('inbox_photos').update({ thumb_path: thumb }).eq('id', id).is('thumb_path', null));
      return Response.json({ saved: true }, { headers: noCache });
    }
    if (stage !== 'complete') throw new HttpError(404, 'This upload action is unavailable.');
    const path = value(form, 'path');
    const filename = value(form, 'filename', 255);
    if (!mine(path) || !filename) throw new InputError('This image is not in your inbox.');
    const info = ensure(await bucket.info(path)) as { size?: number } | null;
    if (!info) throw new HttpError(404, 'The image upload could not be found.');
    let thumb: string | null = value(form, 'thumb_path') || null;
    if (thumb && (!mine(thumb) || thumb === path || !ensure(await bucket.info(thumb)))) thumb = null;
    const result = await db.from('inbox_photos').insert({ path, filename, thumb_path: thumb, size: info.size ?? 1 });
    if (result.error?.code !== '23505') ensure(result);
    return Response.json({ saved: true }, { headers: noCache });
  }
  if (action !== 'move') throw new HttpError(404, 'That action is unavailable.');
  const parsed = parseMoveForm(form);
  if (!parsed.ids.length) return back('Select at least one photo.');
  if (parsed.action === 'delete') return back(`Deleted ${await deleteInboxPhotos(db, parsed.ids)} photo(s).`);
  let target: MoveTarget;
  if (parsed.to.startsWith('blog:') && uuid(parsed.to.slice(5))) target = { kind: 'blog', post_id: parsed.to.slice(5) };
  else {
    if (!uuid(parsed.item)) return back('Choose an item.');
    if (parsed.to === 'photos' || parsed.to === 'attachment') target = { kind: parsed.to, item_id: parsed.item };
    else if (parsed.to === 'journal') {
      const item = ensure(await db.from('items').select('category_id').eq('id', parsed.item).maybeSingle()) as { category_id: string } | null;
      if (!item || !canEdit(member, item.category_id)) throw new HttpError(403, "You don't have edit access for that item.");
      const entry = ensure(await db.from('journal_entries').insert({ item_id: parsed.item, body: parsed.note || 'Photos from my inbox.' })
        .select('id').single()) as { id: string };
      target = { kind: 'journal', item_id: parsed.item, entry_id: entry.id };
    } else return back('Choose where to move the photos.');
  }
  const results = await moveInboxPhotos(db, member, parsed.ids, target);
  const failed = results.filter((r) => !r.moved);
  return back(`Moved ${results.length - failed.length} photo(s).${failed.length ? ` ${failed[0].reason}` : ''}`);
}
```

- [ ] **Step 5: Inbox images**

In `lib/media.ts` `photoGet`, add a branch before `if (!path)`:

```ts
  } else if (kind === 'inbox' && member) {
    const photo = ensure(await db.from('inbox_photos').select('path, thumb_path').eq('id', id).maybeSingle()) as
      { path: string; thumb_path: string | null } | null;
    path = (thumb && photo?.thumb_path) || photo?.path || null;
```

(it continues the existing `if (kind === 'item' && member) { ... } else if (kind === 'blog') { ... }` chain; put it between them) and change the download line to:

```ts
  const bucket = kind === 'item' ? 'watch-photos' : kind === 'inbox' ? 'photo-inbox' : 'blog-photos';
  const { data: image, error } = await db.storage.from(bucket).download(path);
  if (error || !image) return new Response(null, { status: 404, headers: noCache });
  return imageResponse(image, kind === 'blog' ? noCache : keepADay);
```

- [ ] **Step 6: Routes**

In `app/[[...path]]/route.ts`:

- Import: `import { photosGet, photosPost } from '../../lib/inbox.ts';`
- GET, after the `section === 'ai'` line: `if (section === 'photos' && !p1) return await photosGet(db, member, url);`
- POST, after the `section === 'ai'` line: `if (section === 'photos' && p1 && !p2) return await photosPost(db, member, p1, form);`

- [ ] **Step 7: Browser**

In `public/site.js`:

- In the `submit` listener, replace `if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) {` with:

```js
  const confirmText = event.submitter?.dataset.confirm || form.dataset.confirm;
  if (confirmText && !window.confirm(confirmText)) {
```

- Append:

```js
// Photos page: make thumbnails for photos that arrived without one (eg: shared from a phone).
async function makeInboxThumbs() {
  for (const img of document.querySelectorAll('img[data-make-thumb]')) {
    try {
      const original = await fetch('/media/inbox/' + img.dataset.makeThumb);
      if (!original.ok) continue;
      const thumb = await thumbPath('/photos/upload', await original.blob());
      if (thumb) await uploadRequest('/photos/upload', { stage: 'thumb', id: img.dataset.makeThumb, thumb_path: thumb });
    } catch {}
  }
}
if (document.querySelector('img[data-make-thumb]')) void makeInboxThumbs();
```

- [ ] **Step 8: Run all checks**

Run: `npm test && npm run check && npm run build`
Expected: all pass, build succeeds.

- [ ] **Step 9: Propose commit message (do not commit)**

```
feat(Photos): add the Photos page

Settings > Photos uploads into the member's inbox, makes missing
thumbnails, and moves selected photos to item photos, a new journal
entry, an item attachment or (owner) a blog image.
```

---

### Task 5: Android share

**Files:**
- Create: `public/sw.js`
- Modify: `public/manifest.webmanifest`, `public/site.js`, `app/[[...path]]/route.ts`

**Interfaces:**
- Consumes: `POST /photos/upload` (Task 4), `putFile`, `thumbPath`, `uploadRequest` in `site.js`.
- Produces: share target `POST /photos/share` handled by the service worker; cache `shared-photos`; `/photos?shared=1` uploads cached files.

Not unit tested: browser service worker and share sheet. Checked on an Android phone in Task 7.

- [ ] **Step 1: Manifest**

Add to `public/manifest.webmanifest` (after `"icons"`, with a comma after its closing `]`):

```json
  "share_target": {
    "action": "/photos/share",
    "method": "POST",
    "enctype": "multipart/form-data",
    "params": { "files": [{ "name": "photos", "accept": ["image/jpeg", "image/png", "image/webp", "image/avif", "image/gif"] }] }
  }
```

- [ ] **Step 2: Service worker**

Create `public/sw.js`:

```js
// Android share target: keep shared photos in a cache; the Photos page uploads them.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'POST' || url.origin !== self.location.origin || url.pathname !== '/photos/share') return;
  event.respondWith((async () => {
    const form = await event.request.formData();
    const cache = await caches.open('shared-photos');
    let n = 0;
    for (const file of form.getAll('photos')) {
      if (!(file instanceof File)) continue;
      await cache.put('/shared/' + Date.now() + '-' + n++, new Response(file, {
        headers: { 'Content-Type': file.type, 'X-Filename': encodeURIComponent(file.name || 'photo') },
      }));
    }
    return Response.redirect('/photos?shared=1', 303);
  })());
});
```

- [ ] **Step 3: Register and upload shared files**

Append to `public/site.js`:

```js
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// Photos shared from Android wait in a cache until this page uploads them.
async function uploadShared(form) {
  const cache = await caches.open('shared-photos');
  const keys = await cache.keys();
  const status = form.querySelector('.upload-status');
  let saved = 0;
  let skipped = 0;
  for (const request of keys) {
    const response = await cache.match(request);
    const blob = await response.blob();
    const file = new File([blob], decodeURIComponent(response.headers.get('X-Filename') || 'photo'), { type: blob.type });
    status.textContent = 'Saving shared photo ' + (saved + skipped + 1) + ' of ' + keys.length + '…';
    try {
      const path = await putFile('/photos/upload', file);
      await uploadRequest('/photos/upload', { stage: 'complete', path, filename: file.name, thumb_path: await thumbPath('/photos/upload', file) });
      saved++;
    } catch {
      skipped++;
    }
    await cache.delete(request);
  }
  window.location.replace('/photos?' + new URLSearchParams({ message: saved + ' shared photo(s) saved.' + (skipped ? ' ' + skipped + ' could not be saved.' : '') }));
}
const sharedForm = document.querySelector('form[data-upload="/photos/upload"]');
if (sharedForm && 'caches' in window && new URLSearchParams(location.search).has('shared')) void uploadShared(sharedForm);
```

- [ ] **Step 4: Server fallback**

In `app/[[...path]]/route.ts` `POST`, as the first line inside `try {` (before `assertOrigin(request);`):

```ts
    // Shares normally stop at the service worker; this only runs before it is installed.
    if (url.pathname === '/photos/share') {
      return redirect(`/photos?${new URLSearchParams({ message: 'Open Zeit Safe once on this phone, then share the photos again.' })}`);
    }
```

- [ ] **Step 5: Run all checks**

Run: `npm test && npm run check && npm run build`
Expected: all pass. Run `node -e "JSON.parse(require('fs').readFileSync('public/manifest.webmanifest','utf8'))"`: no error.

- [ ] **Step 6: Propose commit message (do not commit)**

```
feat(Photos): accept photos shared from Android

A share target hands files to a service worker cache; the Photos page
uploads them straight to storage, so Vercel's request cap never
applies.
```

---

### Task 6: Connector tools

**Files:**
- Modify: `lib/mcp/tools.ts`, `lib/views.ts` (privacy line), `test/mcp.test.ts`

**Interfaces:**
- Consumes: Task 2 (`checkImageUrl`, `fetchImage`, `filenameFromUrl`, `FetchRefused`), Task 3 (`listInbox`, `saveToInbox`, `moveInboxPhotos`, `deleteInboxPhotos`, `previewOf`, `MoveTarget`), `itemFromForm`, `InputError`.
- Produces in `lib/mcp/tools.ts`: `fieldList(fields: CategoryField[]): string`; `fieldsForm(fields: CategoryField[], title: string, entries: { field: string; value: string; currency?: string }[]): FormData` (throws `InputError`); `toMoveTarget(t: z.infer<typeof schemas.move>['target']): MoveTarget`; schemas `owned`, `inbox`, `importUrls`, `move`, `deletePhotos`; tools `add_owned_item`, `list_inbox_photos`, `import_photos_from_urls`, `move_inbox_photos`, `delete_inbox_photos`.

- [ ] **Step 1: Write the failing tests**

Append to `test/mcp.test.ts`:

```ts
const fieldRows = [
  { id: 'f1', category_id: 'c', label: 'Reference', field_type: 'text', options: null, position: 0, required: false },
  { id: 'f2', category_id: 'c', label: 'Purchase price', field_type: 'money', options: null, position: 1, required: false },
  { id: 'f3', category_id: 'c', label: 'Box', field_type: 'boolean', options: null, position: 2, required: false },
  { id: 'f4', category_id: 'c', label: 'Dial', field_type: 'select', options: ['Black', 'Blue'], position: 3, required: false },
] as const;

test('fieldsForm maps labels to the web form shape', async () => {
  const { fieldsForm } = await import('../lib/mcp/tools.ts');
  const form = fieldsForm(fieldRows as never, ' Black Bay 58 ', [
    { field: 'reference', value: '79030N' }, { field: ' PURCHASE PRICE ', value: '3900', currency: 'usd' },
    { field: 'Box', value: 'true' }, { field: 'Dial', value: 'Blue' },
  ]);
  assert.equal(form.get('title'), 'Black Bay 58');
  assert.equal(form.get('f1'), '79030N');
  assert.equal(form.get('f2'), '3900');
  assert.equal(form.get('f2_currency'), 'usd');
  assert.equal(form.get('f3'), 'on');
  assert.equal(form.get('f4'), 'Blue');
  assert.equal(fieldsForm(fieldRows as never, 'x', [{ field: 'Box', value: 'false' }]).has('f3'), false);
});

test('fieldsForm explains unknown, repeated and bad values', async () => {
  const { fieldsForm, fieldList } = await import('../lib/mcp/tools.ts');
  assert.equal(fieldList(fieldRows as never), 'Reference; Purchase price; Box; Dial (Black, Blue)');
  assert.throws(() => fieldsForm(fieldRows as never, 'x', [{ field: 'Caliber', value: '1' }]),
    /No field named "Caliber"\. Fields: Reference; Purchase price; Box; Dial \(Black, Blue\)\./);
  assert.throws(() => fieldsForm(fieldRows as never, 'x', [{ field: 'Dial', value: 'Blue' }, { field: 'dial', value: 'Black' }]), /given twice/);
  assert.throws(() => fieldsForm(fieldRows as never, 'x', [{ field: 'Box', value: 'yes' }]), /true or false/);
});

test('inbox tool schemas and move targets', async () => {
  const { schemas, toMoveTarget } = await import('../lib/mcp/tools.ts');
  const id = '10000000-0000-0000-0000-0000000000a1';
  assert.equal(schemas.importUrls.safeParse({ urls: Array(6).fill('https://x.test/a.jpg') }).success, false);
  assert.equal(schemas.inbox.safeParse({ limit: 11 }).success, false);
  assert.equal(schemas.move.safeParse({ photo_ids: Array(21).fill(id), target: { item_id: id } }).success, false);
  assert.equal(schemas.owned.safeParse({ category_id: id, title: 'x', status: 'sold' }).success, false);
  assert.equal(schemas.owned.parse({ category_id: id, title: 'x' }).status, 'owned');
  const target = (t: unknown) => toMoveTarget(schemas.move.parse({ photo_ids: [id], target: t }).target);
  assert.deepEqual(target({ item_id: id }), { kind: 'photos', item_id: id });
  assert.deepEqual(target({ item_id: id, as: 'attachment' }), { kind: 'attachment', item_id: id });
  assert.deepEqual(target({ item_id: id, entry_id: id }), { kind: 'journal', item_id: id, entry_id: id });
  assert.deepEqual(target({ post_id: id }), { kind: 'blog', post_id: id });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test`
Expected: the 3 new tests fail (`fieldsForm is not a function`, `schemas.importUrls` undefined).

- [ ] **Step 3: Implement**

In `lib/mcp/tools.ts`:

Imports, added:

```ts
import { deleteInboxPhotos, listInbox, moveInboxPhotos, previewOf, saveToInbox } from '../inbox.ts';
import type { MoveTarget } from '../inbox.ts';
import { InputError, itemFromForm } from '../model.ts';
import { checkImageUrl, fetchImage, FetchRefused, filenameFromUrl } from '../photo-fetch.ts';
```

(merge `InputError, itemFromForm` into the existing `../model.ts` import line.)

Add to `schemas`:

```ts
  owned: z.object({
    category_id: uuid,
    title: text(160).describe('Name as the owner says it, eg: "Tudor Black Bay 58"'),
    status: z.enum(['owned', 'in_service', 'loaned']).default('owned'),
    fields: z.array(z.object({
      field: z.string().min(1).max(100).describe('Field label in this category, eg: "Reference"'),
      value: z.string().max(10000).describe('Dates as YYYY-MM-DD, booleans as true or false, money as the amount'),
      currency: z.string().max(3).optional().describe('Three-letter currency for money fields, eg: USD'),
    })).max(50).optional(),
    tags: z.array(z.string().min(1).max(40)).max(10).optional(),
    note: text(MAX_ENTRY).optional().describe('Becomes the first journal entry'),
  }),
  inbox: z.object({
    limit: z.number().int().min(1).max(10).default(10),
    before: z.string().datetime({ offset: true }).optional().describe('Only photos added before this'),
  }),
  importUrls: z.object({ urls: z.array(z.string().max(2000)).min(1).max(5) }),
  move: z.object({
    photo_ids: z.array(uuid).min(1).max(20),
    target: z.union([
      z.object({ item_id: uuid, entry_id: uuid }).describe('Attach to an existing journal entry'),
      z.object({ item_id: uuid, as: z.literal('attachment') }).describe('Add as an item attachment'),
      z.object({ item_id: uuid }).describe("Add to the item's photos"),
      z.object({ post_id: uuid }).describe('Set a blog post image (owner, one photo)'),
    ]),
  }),
  deletePhotos: z.object({ photo_ids: z.array(uuid).min(1).max(50) }),
```

Add helpers after `suggestPromptText`:

```ts
export const fieldList = (fields: CategoryField[]) => fields.map((f) =>
  f.field_type === 'select' && f.options?.length ? `${f.label} (${f.options.join(', ')})` : f.label).join('; ') || 'none';

// Same shape the web item form posts, so itemFromForm validates it.
export function fieldsForm(fields: CategoryField[], title: string, entries: { field: string; value: string; currency?: string }[]) {
  const form = new FormData();
  form.set('title', title.trim());
  const byLabel = new Map(fields.map((f) => [f.label.trim().toLowerCase(), f]));
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = entry.field.trim().toLowerCase();
    const field = byLabel.get(key);
    if (!field) throw new InputError(`No field named "${entry.field.trim()}". Fields: ${fieldList(fields)}.`);
    if (seen.has(key)) throw new InputError(`"${field.label}" is given twice.`);
    seen.add(key);
    const raw = entry.value.trim();
    if (field.field_type === 'boolean') {
      if (raw.toLowerCase() === 'true') form.set(field.id, 'on');
      else if (raw.toLowerCase() !== 'false') throw new InputError(`${field.label} must be true or false.`);
      continue;
    }
    form.set(field.id, raw);
    if (field.field_type === 'money') form.set(`${field.id}_currency`, (entry.currency ?? '').trim());
  }
  return form;
}

type MoveInput = z.infer<typeof schemas.move>['target'];
export function toMoveTarget(t: MoveInput): MoveTarget {
  if ('post_id' in t) return { kind: 'blog', post_id: t.post_id };
  if ('entry_id' in t) return { kind: 'journal', item_id: t.item_id, entry_id: t.entry_id };
  if ('as' in t) return { kind: 'attachment', item_id: t.item_id };
  return { kind: 'photos', item_id: t.item_id };
}
```

Add a content wrapper after `class ToolError extends Error {}`:

```ts
type Block = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
class ToolContent {
  constructor(readonly content: Block[]) {}
}
```

Add to `tools` (after `add_wishlist_item`):

```ts
  async add_owned_item(ctx: Ctx, { category_id, title, status, fields: entries, tags, note }: z.infer<typeof schemas.owned>) {
    if (!canEdit(ctx.member, category_id)) throw new ToolError(`You don't have edit access for this category.`);
    const fieldRows = (check(await ctx.db.from('category_fields').select('*').eq('category_id', category_id).order('position'),
      'read this category') ?? []) as CategoryField[];
    let parsed;
    try {
      parsed = itemFromForm(fieldRows, fieldsForm(fieldRows, title, entries ?? []));
    } catch (error) {
      if (error instanceof InputError) throw new ToolError(error.message);
      throw error;
    }
    const item = check(await ctx.db.from('items').insert({ category_id, title: parsed.title, status }).select('id').single(),
      'add to this category') as { id: string };
    if (parsed.values.length) check(await ctx.db.from('item_values').insert(parsed.values.map((v) => ({ ...v, item_id: item.id }))), 'save its details');
    if (tags?.length) check(await ctx.db.rpc('add_item_tags', { p_item_id: item.id, p_names: tags }), 'tag this item');
    if (note) check(await ctx.db.from('journal_entries').insert({ item_id: item.id, body: note }), `this item's journal`);
    return { item_id: item.id, status, link: itemLink(ctx.origin, category_id, item.id), photos_link: `${ctx.origin}/photos` };
  },

  async list_inbox_photos(ctx: Ctx, { limit, before }: z.infer<typeof schemas.inbox>) {
    const photos = await listInbox(ctx.db, limit, before);
    const blocks: Block[] = [{ type: 'text', text: JSON.stringify(photos.map((p) => ({
      photo_id: p.id, filename: p.filename, added: p.created_at, bytes: p.size })), null, 2) }];
    for (const p of photos) {
      const preview = await previewOf(ctx.db, p);
      blocks.push(preview ? { type: 'text', text: `Preview of ${p.id}:` } : { type: 'text', text: `No preview for ${p.id} (too large).` });
      if (preview) blocks.push({ type: 'image', ...preview });
    }
    return new ToolContent(blocks);
  },

  async import_photos_from_urls(ctx: Ctx, { urls }: z.infer<typeof schemas.importUrls>) {
    const results = [];
    for (const raw of urls) {
      try {
        const url = checkImageUrl(raw);
        const { bytes, mime } = await fetchImage(url);
        const id = await saveToInbox(ctx.db, ctx.member.user_id, bytes, mime, filenameFromUrl(url, mime));
        results.push({ url: raw, saved: true, photo_id: id });
      } catch (error) {
        results.push({ url: raw, saved: false, reason: error instanceof FetchRefused ? error.message : "Couldn't save it. Try again." });
      }
    }
    return { results, photos_link: `${ctx.origin}/photos` };
  },

  async move_inbox_photos(ctx: Ctx, { photo_ids, target }: z.infer<typeof schemas.move>) {
    let results;
    try {
      results = await moveInboxPhotos(ctx.db, ctx.member, photo_ids, toMoveTarget(target));
    } catch (error) {
      if (error instanceof Error && 'status' in error) throw new ToolError(error.message);
      throw error;
    }
    return results.map((r) => ({ photo_id: r.photo_id, moved: r.moved, ...(r.reason ? { reason: r.reason } : {}),
      ...(r.moved && r.post_id ? { link: `${ctx.origin}/blog/manage/${r.post_id}` } : {}),
      ...(r.moved && r.entry_id ? { link: entryLink(ctx.origin, r.category_id!, r.item_id!, r.entry_id) } : {}),
      ...(r.moved && r.item_id && !r.entry_id ? { link: itemLink(ctx.origin, r.category_id!, r.item_id) } : {}) }));
  },

  async delete_inbox_photos(ctx: Ctx, { photo_ids }: z.infer<typeof schemas.deletePhotos>) {
    return { deleted: await deleteInboxPhotos(ctx.db, photo_ids) };
  },
```

Change the `run` call in `registerZeitSafeTools`:

```ts
          const run = tools[def.name] as (c: Ctx, a: Record<string, unknown>) => Promise<Snapshot | ToolContent>;
          const result = await run({ db: databaseForToken(auth.token), member: auth.extra.member, origin: origin() }, args);
          console.info(JSON.stringify({ mcp: def.name, user: auth.extra.userId, client: auth.clientId, ok: true, ms: Date.now() - started }));
          return result instanceof ToolContent ? { content: result.content } : json(result);
```

Add annotations and definitions:

```ts
const destructive = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
```

and append to `definitions`:

```ts
  { name: 'add_owned_item', title: 'Add an owned item', input: schemas.owned, annotations: write(false),
    description: 'Record an item the owner has (owned, in service or loaned) with its field values by label, optional tags '
      + 'and a first journal note. An unknown label returns the list of field labels and choices. Confirm the details first. '
      + 'For the owner\'s own photos, send them photos_link, then file the photos with list_inbox_photos and move_inbox_photos.' },
  { name: 'list_inbox_photos', title: 'List inbox photos', input: schemas.inbox, annotations: read,
    description: 'Photos waiting in the signed-in member\'s private inbox, newest first, with small previews to tell them apart.' },
  { name: 'import_photos_from_urls', title: 'Import photos from URLs', input: schemas.importUrls,
    annotations: { ...write(false), openWorldHint: true },
    description: 'Download up to 5 public https image URLs (eg: a dealer listing) into the inbox. JPEG, PNG, WebP, AVIF or GIF up to 20 MB. '
      + 'Only for photos already online; photos attached in this chat can\'t be passed here, so send photos_link instead.' },
  { name: 'move_inbox_photos', title: 'File inbox photos', input: schemas.move, annotations: write(false),
    description: 'Move inbox photos to an item\'s photos, an existing journal entry, an item attachment, or (owner, one photo) a blog '
      + 'post image. Say which photos go where and get a go-ahead first.' },
  { name: 'delete_inbox_photos', title: 'Delete inbox photos', input: schemas.deletePhotos, annotations: destructive,
    description: 'Permanently delete photos from the inbox. Only when the owner asks.' },
```

Replace `instructions`' last sentence (`' To suggest similar items, ...'`) so the string ends:

```ts
  + ' To suggest similar items, use collection_profile, then add_wishlist_item for the ones the owner picks.'
  + ' To record a watch the owner has, use add_owned_item. Photos attached in chat can\'t reach Zeit Safe: send the photos_link, '
  + 'then use list_inbox_photos and move_inbox_photos; use import_photos_from_urls only for photos already online.';
```

In `lib/views.ts` `privacyPage`, replace the connected-apps `<li>` (`Apps the owner connects ... They cannot delete anything.</li>`) with:

```ts
  <li>Apps the owner connects (eg: Claude through the Zeit Safe connector) can read the collection, add items, wishlist items,
  journal entries, tags, links and photos, and file photos from the member's inbox. When asked to list inbox photos they receive
  small previews. They cannot delete anything except photos in the member's own inbox.</li>
  <li>Photos in a member's inbox are visible only to that member until they move them.</li>
```

- [ ] **Step 4: Run all checks**

Run: `npm test && npm run check && npm run build`
Expected: all pass. `grep -n "'list_inbox_photos'\|'add_owned_item'" lib/mcp/tools.ts` shows each name in `tools` and `definitions`.

- [ ] **Step 5: Propose commit message (do not commit)**

```
feat(MCP): add owned items and file inbox photos

add_owned_item validates fields like the web form. Inbox tools list
photos with previews, import public image URLs, move photos to items,
journals, attachments or a blog image, and delete them.
```

---

### Task 7: Final checks and live verification

- [ ] **Step 1: Full suite**

Run: `supabase test db && npm test && npm run check && npm run build`
Expected: 8 of 8 database suites, all unit tests, clean check, build ok.

- [ ] **Step 2: Live check (after deploy, by the user)**

1. Settings > Photos: upload 3 photos; thumbnails appear.
2. Move one to a watch's photos, one to a new journal entry, one as an attachment; each shows in the right place and leaves the inbox.
3. From a Claude chat: "list my inbox photos" shows previews; "add a Tudor Black Bay 58, reference 79030N, paid 3900 USD on 2026-12-20"; "move the photo of the dial to it".
4. Import a dealer photo URL from chat; a HEIC URL is refused with the Photos page hint.
5. On Android, install Zeit Safe (Add to Home screen), open it once, then Share > Zeit Safe from Photos; the photos land in the inbox.
6. As owner, move one photo to a blog post image.

- [ ] **Step 3: Propose one commit message for everything uncommitted**

Run `git status`, then propose one message covering all of it.
