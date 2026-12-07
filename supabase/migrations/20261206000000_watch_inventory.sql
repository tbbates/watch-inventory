create schema watch_inventory_private;
revoke all on schema watch_inventory_private from public;
grant usage on schema watch_inventory_private to authenticated;

create table public.members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  role text not null check (role in ('owner', 'editor', 'viewer'))
);

create unique index members_single_owner on public.members (role) where role = 'owner';

-- Bootstrap the collection once as postgres. Substitute the confirmed owner's Auth user ID.
-- insert into public.members (user_id, email, role)
-- select id, lower(email), 'owner' from auth.users
-- where id = '<owner-auth-user-uuid>'::uuid and email_confirmed_at is not null;

create table public.collection_invites (
  email text primary key check (email <> '' and email = lower(email)),
  role text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now()
);

create table public.watches (
  id uuid primary key default gen_random_uuid(),
  manufacturer text not null,
  model text not null,
  reference text,
  serial_number text,
  purchase_date date,
  purchase_price numeric,
  currency text,
  dial_color text,
  case_material text,
  movement_type text,
  caliber text,
  lug_width numeric,
  created_at timestamptz not null default now()
);

create table public.watch_photos (
  id uuid primary key default gen_random_uuid(),
  watch_id uuid not null references public.watches (id) on delete cascade,
  path text not null unique,
  filename text not null,
  is_cover boolean not null default false,
  created_at timestamptz not null default now()
);

create index watch_photos_watch_id on public.watch_photos (watch_id);
create unique index watch_photos_one_cover_per_watch on public.watch_photos (watch_id) where is_cover;

create table public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  watch_id uuid not null references public.watches (id) on delete cascade,
  author_id uuid not null default auth.uid(),
  body text not null,
  created_at timestamptz not null default now(),
  author_email text not null default (auth.jwt() ->> 'email')
);

-- Keep historical attribution when a user is removed from Auth.
create index journal_entries_watch_date on public.journal_entries (watch_id, created_at);

create table public.blog_posts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  body text not null,
  published_at timestamptz,
  discussion_enabled boolean not null default false,
  discord_channel_id text,
  watch_id uuid references public.watches (id) on delete set null,
  image_path text
);

create index blog_posts_watch_id on public.blog_posts (watch_id);
create index blog_posts_published_image on public.blog_posts (image_path, published_at)
  where image_path is not null and published_at is not null;

alter table public.members enable row level security;
alter table public.collection_invites enable row level security;
alter table public.watches enable row level security;
alter table public.watch_photos enable row level security;
alter table public.journal_entries enable row level security;
alter table public.blog_posts enable row level security;

-- Clear Supabase's automatic Data API grants before granting app operations.
revoke all on public.members, public.collection_invites, public.watches,
  public.watch_photos, public.journal_entries, public.blog_posts from public, anon, authenticated;

grant select, update (role), delete on public.members to authenticated;
grant select, insert, update (email, role), delete on public.collection_invites to authenticated;
grant select, insert, delete on public.watches to authenticated;
grant update (manufacturer, model, reference, serial_number, purchase_date, purchase_price, currency,
  dial_color, case_material, movement_type, caliber, lug_width) on public.watches to authenticated;
grant select, insert, update (path, filename), delete on public.watch_photos to authenticated;
grant select, insert on public.journal_entries to authenticated;
grant select, insert, update, delete on public.blog_posts to authenticated;

create function watch_inventory_private.collection_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.members where user_id = (select auth.uid());
$$;

revoke all on function watch_inventory_private.collection_role() from public, anon, authenticated;
grant execute on function watch_inventory_private.collection_role() to authenticated;

create policy members_read on public.members for select to authenticated
  using (user_id = (select auth.uid()) or (select watch_inventory_private.collection_role()) = 'owner');

create policy members_change_role on public.members for update to authenticated
  using (role <> 'owner' and (select watch_inventory_private.collection_role()) = 'owner')
  with check (role in ('editor', 'viewer') and (select watch_inventory_private.collection_role()) = 'owner');

create policy members_revoke on public.members for delete to authenticated
  using (role <> 'owner' and (select watch_inventory_private.collection_role()) = 'owner');

create policy invites_owner on public.collection_invites for all to authenticated
  using ((select watch_inventory_private.collection_role()) = 'owner')
  with check ((select watch_inventory_private.collection_role()) = 'owner');

create policy watches_read on public.watches for select to authenticated
  using ((select watch_inventory_private.collection_role()) is not null);

create policy watches_create on public.watches for insert to authenticated
  with check ((select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy watches_edit on public.watches for update to authenticated
  using ((select watch_inventory_private.collection_role()) in ('owner', 'editor'))
  with check ((select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy watches_delete on public.watches for delete to authenticated
  using ((select watch_inventory_private.collection_role()) = 'owner');

create policy watch_photos_read on public.watch_photos for select to authenticated
  using ((select watch_inventory_private.collection_role()) is not null);

create policy watch_photos_create on public.watch_photos for insert to authenticated
  with check (not is_cover and (select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy watch_photos_edit on public.watch_photos for update to authenticated
  using ((select watch_inventory_private.collection_role()) in ('owner', 'editor'))
  with check ((select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy watch_photos_delete on public.watch_photos for delete to authenticated
  using ((select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy journal_read on public.journal_entries for select to authenticated
  using ((select watch_inventory_private.collection_role()) is not null);

create policy journal_write on public.journal_entries for insert to authenticated
  with check (
    (select watch_inventory_private.collection_role()) in ('owner', 'editor')
    and author_id = (select auth.uid())
    and author_email = (select auth.jwt() ->> 'email')
  );

create policy blog_posts_owner on public.blog_posts for all to authenticated
  using ((select watch_inventory_private.collection_role()) = 'owner')
  with check ((select watch_inventory_private.collection_role()) = 'owner');

-- The view uses its owner's read privileges so private base-table access stays owner-only.
create view public.published_blog_posts with (security_barrier = true) as
  select id, slug, title, body, published_at, discussion_enabled, discord_channel_id, image_path
  from public.blog_posts
  where published_at <= now();

revoke all on public.published_blog_posts from public, anon, authenticated;
grant select on public.published_blog_posts to anon, authenticated;

create function public.claim_collection_invite()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  verified_email text;
  member_role text;
  invite_role text;
begin
  select role into member_role from public.members where user_id = caller_id;
  if found then
    return member_role;
  end if;

  select lower(email) into verified_email from auth.users
  where id = caller_id and email_confirmed_at is not null
    and lower(email) = lower(auth.jwt() ->> 'email');

  if verified_email is null then
    return null;
  end if;

  select role into invite_role from public.collection_invites
  where email = verified_email
  for update;

  if found then
    insert into public.members (user_id, email, role)
    values (caller_id, verified_email, invite_role)
    on conflict (user_id) do nothing
    returning role into member_role;

    if found then
      delete from public.collection_invites where email = verified_email;
      return member_role;
    end if;
  end if;

  -- A concurrent claim for this user may already have completed.
  select role into member_role from public.members where user_id = caller_id;
  return member_role;
end;
$$;

create function public.set_watch_cover(photo_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_watch_id uuid;
begin
  if coalesce(watch_inventory_private.collection_role(), '') not in ('owner', 'editor') then
    raise insufficient_privilege using message = 'Only owners and editors can set a watch cover';
  end if;

  -- Serialize cover changes for the same watch and lock the selected photo before clearing the cover.
  select watch.id into target_watch_id
  from public.watches as watch
  join public.watch_photos as photo on photo.watch_id = watch.id
  where photo.id = photo_id
  for no key update of watch;

  perform 1 from public.watch_photos
  where id = photo_id and watch_id = target_watch_id
  for update;

  if not found then
    raise no_data_found using message = 'Watch photo not found';
  end if;

  update public.watch_photos set is_cover = false
  where watch_id = target_watch_id and is_cover and id <> photo_id;

  update public.watch_photos set is_cover = true where id = photo_id and not is_cover;
end;
$$;

revoke all on function public.claim_collection_invite(), public.set_watch_cover(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_collection_invite(), public.set_watch_cover(uuid)
  to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
select bucket, bucket, false, 20971520, array['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif']
from unnest(array['watch-photos', 'blog-photos']) as buckets(bucket);

create policy watch_objects_read on storage.objects for select to authenticated
  using (bucket_id = 'watch-photos' and (select watch_inventory_private.collection_role()) is not null);

create policy watch_objects_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'watch-photos' and (select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy watch_objects_edit on storage.objects for update to authenticated
  using (bucket_id = 'watch-photos' and (select watch_inventory_private.collection_role()) in ('owner', 'editor'))
  with check (bucket_id = 'watch-photos' and (select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy watch_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'watch-photos' and (select watch_inventory_private.collection_role()) in ('owner', 'editor'));

create policy blog_objects_published on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'blog-photos'
    -- Limit public access to downloads that re-check the publication state.
    and (select current_setting('storage.operation', true)) in (
      'storage.object.get_authenticated', 'object.get_authenticated'
    )
    and exists (
      select 1 from public.published_blog_posts where image_path = storage.objects.name
    )
  );

create policy blog_objects_owner on storage.objects for all to authenticated
  using (bucket_id = 'blog-photos' and (select watch_inventory_private.collection_role()) = 'owner')
  with check (bucket_id = 'blog-photos' and (select watch_inventory_private.collection_role()) = 'owner');
