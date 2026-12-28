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
