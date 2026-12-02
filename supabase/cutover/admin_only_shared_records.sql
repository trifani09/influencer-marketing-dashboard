-- Run after the foundation migration and after assigning the dashboard operators.
begin;
do $$
begin
  if not exists (select 1 from public.user_roles where role = 'admin') then
    raise exception 'Assign at least one admin before applying the cutover';
  end if;
end
$$;

-- Restrictive policies also gate access granted by existing permissive policies.
create policy noor_require_admin_shared_campaigns
  on public.shared_campaign_records as restrictive for all to public
  using ((select auth.uid()) is not null and (select public.noor_role()) = 'admin')
  with check ((select auth.uid()) is not null and (select public.noor_role()) = 'admin');
create policy noor_require_admin_shared_creators
  on public.shared_creator_records as restrictive for all to public
  using ((select auth.uid()) is not null and (select public.noor_role()) = 'admin')
  with check ((select auth.uid()) is not null and (select public.noor_role()) = 'admin');

revoke all on public.shared_campaign_records, public.shared_creator_records from anon;
commit;
