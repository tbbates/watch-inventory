-- Connected apps (OAuth tokens) may add items, their values and photos.
-- The permissive policies still limit inserts to categories the member edits.
-- Updates, deletes and every other insert block stay.
drop policy oauth_no_insert on public.items;
drop policy oauth_no_insert on public.item_values;
drop policy oauth_no_insert on public.item_photos;

drop policy oauth_no_object_insert on storage.objects;
create policy oauth_no_object_insert on storage.objects as restrictive for insert to authenticated
  with check ((select auth.jwt() ->> 'client_id') is null or bucket_id = 'watch-photos');
