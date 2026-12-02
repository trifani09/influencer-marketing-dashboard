begin;

create function public.noor_analytics_trends(campaign text, from_date date, to_date date,
  grain text, filters jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  since_at timestamptz := from_date::timestamp at time zone 'Asia/Jakarta';
  until_at timestamptz := to_date::timestamp at time zone 'Asia/Jakarta';
  platform_filter text := lower(filters->>'platform');
  creator uuid := (filters->>'creator')::uuid;
  currency_code text := filters->>'currency';
  result jsonb;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  if from_date is null or to_date is null or to_date-from_date not between 1 and 366
    or grain is null or grain not in ('day','week','month')
    then raise sqlstate 'PT422' using message='Invalid trend date range or interval'; end if;
  if campaign is not null and not exists(select 1 from public.campaign_details c where c.campaign_id=campaign)
    then raise sqlstate 'PT404' using message='Campaign not found'; end if;
  with campaigns as materialized (
    select c.* from public.campaign_details c
    where (campaign is null and c.archived_at is null or c.campaign_id=campaign)
      and (filters->>'campaign_status' is null or c.status=filters->>'campaign_status')
      and (platform_filter is null or exists(select 1 from unnest(c.platforms) p where lower(p)=platform_filter))
  ), event_rows as (
    select c.created_at happened_at,'campaigns_created' metric,null::text currency,null::numeric amount
      from campaigns c where creator is null and c.created_at>=since_at and c.created_at<until_at
    union all
    select r.registered_at,'creators_registered',null,null from public.noor_analytics_creator_dates() r
      where campaign is null and platform_filter is null and filters->>'campaign_status' is null
        and (creator is null or r.user_id=creator) and r.registered_at>=since_at and r.registered_at<until_at
    union all
    select a.submitted_at,'applications_submitted',null,null from public.campaign_applications a join campaigns c using(campaign_id)
      where a.submitted_at>=since_at and a.submitted_at<until_at and (creator is null or a.creator_user_id=creator)
        and (platform_filter is null or lower(a.social_account_snapshot->>'platform')=platform_filter)
        and (filters->>'application_status' is null or a.status=filters->>'application_status')
    union all
    select h.recorded_at,'application_approvals',null,null from public.campaign_application_status_history h
      join public.campaign_applications a on a.id=h.application_id join campaigns c using(campaign_id)
      where h.status='approved' and h.recorded_at>=since_at and h.recorded_at<until_at
        and (creator is null or a.creator_user_id=creator)
        and (platform_filter is null or lower(a.social_account_snapshot->>'platform')=platform_filter)
        and (filters->>'application_status' is null or a.status=filters->>'application_status')
    union all
    select r.reviewed_at,'deliverables_approved',null,null from public.campaign_submission_reviews r
      join public.campaign_content_submissions s on s.id=r.submission_id
      join public.campaign_execution_deliverables d on d.id=s.deliverable_id
      join public.campaign_assignments a on a.id=d.assignment_id join campaigns c using(campaign_id)
      where r.decision='approved' and r.reviewed_at>=since_at and r.reviewed_at<until_at
        and (creator is null or a.creator_user_id=creator) and (platform_filter is null or lower(d.platform)=platform_filter)
        and (filters->>'deliverable_status' is null or d.status=filters->>'deliverable_status')
    union all
    select x.recognized_at,'spending',x.currency,x.amount from public.analytics_recognized_costs x join campaigns c using(campaign_id)
      where creator is null and x.recognized_at>=since_at and x.recognized_at<until_at and (currency_code is null or x.currency=currency_code)
    union all
    select p.payment_date::timestamp at time zone 'Asia/Jakarta','payments',p.currency,p.amount
      from public.campaign_creator_payments p join public.campaign_creator_fees f on f.id=p.fee_id join campaigns c on c.campaign_id=f.campaign_id
      where p.status='paid' and p.payment_date>=from_date and p.payment_date<to_date
        and (creator is null or f.creator_user_id=creator) and (currency_code is null or p.currency=currency_code)
  ), buckets as (
    select date_trunc(grain,happened_at at time zone 'Asia/Jakarta')::date period,metric,currency,
      count(*) as count,sum(amount)::text amount from event_rows group by 1,2,3
  )
  select coalesce(jsonb_agg(to_jsonb(b) order by period,metric,currency),'[]'::jsonb) into result from buckets b;
  return result;
end
$$;
revoke all on function public.noor_analytics_trends(text,date,date,text,jsonb) from public,anon;
grant execute on function public.noor_analytics_trends(text,date,date,text,jsonb) to authenticated;
commit;
