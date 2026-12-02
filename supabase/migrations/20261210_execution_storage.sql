begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('noor-execution-v1', 'noor-execution-v1', false, 52428800,
  array['image/jpeg','image/png','image/webp','application/pdf','video/mp4','video/webm']);

create function public.noor_execution_upload_valid(path text, owner_id uuid, proof boolean)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from storage.objects o where o.bucket_id = 'noor-execution-v1' and o.name = path
      and o.owner_id = $2::text and split_part(o.name, '/', 1) = $2::text
      and o.metadata->>'mimetype' = any(case when proof
        then array['image/jpeg','image/png','image/webp','application/pdf']
        else array['image/jpeg','image/png','image/webp','application/pdf','video/mp4','video/webm'] end)
      and case when o.metadata->>'size' ~ '^[0-9]{1,12}$'
        then (o.metadata->>'size')::bigint between 1 and (case when proof then 10485760 else 52428800 end)
        else false end
  )
$$;
revoke all on function public.noor_execution_upload_valid(text,uuid,boolean) from public, anon, authenticated;

create function public.noor_execution_upload_visible(path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    split_part(path, '/', 1) = auth.uid()::text or (
      public.noor_role() = 'admin' and exists (
        select 1 from public.campaign_submission_files f where f.object_path = path
      )
    )
  )
$$;
revoke all on function public.noor_execution_upload_visible(text) from public;
grant execute on function public.noor_execution_upload_visible(text) to anon, authenticated;

create policy noor_execution_upload_write on storage.objects for insert to authenticated
  with check (bucket_id = 'noor-execution-v1');
create policy noor_execution_upload_write_guard on storage.objects as restrictive for insert to public
  with check (bucket_id <> 'noor-execution-v1' or (
    owner_id = (select auth.uid())::text
    and name ~ ('^' || (select auth.uid())::text || '/[a-f0-9-]{36}\.(jpg|jpeg|png|webp|pdf|mp4|webm)$')
  ));
create policy noor_execution_upload_read on storage.objects for select to authenticated
  using (bucket_id = 'noor-execution-v1' and public.noor_execution_upload_visible(name));
create policy noor_execution_upload_read_guard on storage.objects as restrictive for select to public
  using (bucket_id <> 'noor-execution-v1' or public.noor_execution_upload_visible(name));
create policy noor_execution_upload_update_guard on storage.objects as restrictive for update to public
  using (bucket_id <> 'noor-execution-v1') with check (bucket_id <> 'noor-execution-v1');
create policy noor_execution_upload_delete_guard on storage.objects as restrictive for delete to public
  using (bucket_id <> 'noor-execution-v1');

commit;
