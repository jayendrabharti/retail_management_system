-- Local enhancement Auth/Storage project only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('avatars', 'avatars', true, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('images', 'images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "Local users upload app images"
on storage.objects for insert to authenticated
with check (bucket_id in ('avatars', 'images') and owner_id = (select auth.uid())::text);

create policy "Local users read their image metadata"
on storage.objects for select to authenticated
using (bucket_id in ('avatars', 'images') and owner_id = (select auth.uid())::text);

create policy "Local users delete their own images"
on storage.objects for delete to authenticated
using (bucket_id in ('avatars', 'images') and owner_id = (select auth.uid())::text);
