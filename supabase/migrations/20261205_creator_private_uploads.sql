begin;

-- Dedicated private bucket because the legacy repository declares no Storage bucket.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('noor-private-v2', 'noor-private-v2', false, 10485760,
  array['image/jpeg','image/png','image/webp','application/pdf']);

create function public.noor_upload_owned(path text, owner_id uuid, max_size integer, accepted text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from storage.objects o
    where o.bucket_id = 'noor-private-v2' and o.name = path
      and split_part(o.name, '/', 1) = owner_id::text
      and o.owner_id = owner_id::text
      and o.metadata->>'mimetype' = any(accepted)
      and case when o.metadata->>'size' ~ '^[0-9]{1,12}$'
        then (o.metadata->>'size')::bigint between 1 and max_size else false end
  )
$$;
revoke all on function public.noor_upload_owned(text, uuid, integer, text[]) from public, anon, authenticated;

create policy noor_upload_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'noor-private-v2' and owner_id = (select auth.uid())::text
    and name ~ ('^' || (select auth.uid())::text || '/[a-f0-9-]{36}\.(jpg|jpeg|png|webp|pdf)$'));
create policy noor_upload_insert_boundary on storage.objects as restrictive for insert to public
  with check (bucket_id <> 'noor-private-v2' or (
    owner_id = (select auth.uid())::text
    and name ~ ('^' || (select auth.uid())::text || '/[a-f0-9-]{36}\.(jpg|jpeg|png|webp|pdf)$')));

create function public.noor_can_read_upload(path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    split_part(path, '/', 1) = auth.uid()::text or (
      public.noor_role() = 'admin' and (
        exists (select 1 from public.creator_profiles p where p.photo_path = path)
        or exists (select 1 from public.creator_portfolio_files p where p.object_path = path)
        or exists (select 1 from public.campaign_application_files f where f.object_path = path)
      )
    )
  )
$$;
revoke all on function public.noor_can_read_upload(text) from public;
grant execute on function public.noor_can_read_upload(text) to anon, authenticated;
create policy noor_upload_read on storage.objects for select to authenticated
  using (bucket_id = 'noor-private-v2' and public.noor_can_read_upload(name));
create policy noor_upload_read_boundary on storage.objects as restrictive for select to public
  using (bucket_id <> 'noor-private-v2' or public.noor_can_read_upload(name));
create policy noor_upload_immutable_update on storage.objects as restrictive for update to public
  using (bucket_id <> 'noor-private-v2') with check (bucket_id <> 'noor-private-v2');
create policy noor_upload_immutable_delete on storage.objects as restrictive for delete to public
  using (bucket_id <> 'noor-private-v2');

commit;
