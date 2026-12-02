begin;

create function public.noor_analytics_report(scope text, campaign text, creator uuid, filters jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  administrator boolean := public.noor_role() = 'admin';
  actor uuid := auth.uid();
  since_at timestamptz := (filters->>'from_at')::timestamptz;
  until_at timestamptz := (filters->>'to_at')::timestamptz;
  platform_filter text := lower(filters->>'platform');
  campaign_state text := filters->>'campaign_status';
  application_state text := filters->>'application_status';
  deliverable_state text := filters->>'deliverable_status';
  currency_code text := filters->>'currency';
  row_limit integer := coalesce((filters->>'limit')::integer,25);
  row_offset integer := coalesce((filters->>'offset')::integer,0);
  result jsonb;
begin
  if actor is null or (not administrator and (scope is distinct from 'creator' or creator is distinct from actor))
    then raise insufficient_privilege; end if;
  if scope is null or scope not in ('platform','campaign','creator','financial')
    or row_limit not between 1 and 100 or row_offset not between 0 and 999900
    or (since_at is not null and until_at is not null and since_at>=until_at)
    then raise sqlstate 'PT422' using message='Invalid report filters'; end if;
  if scope='campaign' and not exists(select 1 from public.campaign_details c where c.campaign_id=campaign)
    then raise sqlstate 'PT404' using message='Campaign not found'; end if;
  if scope='creator' and not exists(select 1 from public.creator_profiles p where p.user_id=creator)
    then raise sqlstate 'PT404' using message='Creator not found'; end if;

  with campaigns as materialized (
    select c.*, case when c.status='registration_open' and c.registration_deadline<=now()
      then 'registration_closed' else c.status end as effective_status
    from public.campaign_details c where administrator
      and (campaign is null and c.archived_at is null or c.campaign_id=campaign)
      and (campaign_state is null or campaign_state=c.status)
      and (platform_filter is null or exists(select 1 from unnest(c.platforms) p where lower(p)=platform_filter))
  ), applications as materialized (
    select a.* from public.campaign_applications a where
      (not administrator or exists(select 1 from campaigns c where c.campaign_id=a.campaign_id))
      and (campaign is null or a.campaign_id=campaign)
      and (creator is null or a.creator_user_id=creator)
      and (platform_filter is null or lower(a.social_account_snapshot->>'platform')=platform_filter)
      and (application_state is null or a.status=application_state)
      and (since_at is null or a.submitted_at>=since_at) and (until_at is null or a.submitted_at<until_at)
  ), assignments as materialized (
    select a.* from public.campaign_assignments a where
      (not administrator or exists(select 1 from campaigns c where c.campaign_id=a.campaign_id))
      and (campaign is null or a.campaign_id=campaign)
      and (creator is null or a.creator_user_id=creator)
      and (since_at is null or a.assigned_at>=since_at) and (until_at is null or a.assigned_at<until_at)
  ), deliverables as materialized (
    select d.* from public.campaign_deliverable_progress d join assignments a on a.id=d.assignment_id
    where (platform_filter is null or lower(d.platform)=platform_filter)
      and (deliverable_state is null or d.status=deliverable_state)
  ), first_decisions as (
    select h.application_id,min(h.recorded_at) decided_at,bool_or(h.status='approved') ever_approved
    from public.campaign_application_status_history h join applications a on a.id=h.application_id
    where h.status in ('approved','rejected') group by h.application_id
  ), first_submissions as (
    select distinct on (s.deliverable_id) s.deliverable_id,s.submitted_at
    from public.campaign_content_submissions s join deliverables d on d.id=s.deliverable_id
    order by s.deliverable_id,s.version
  ), fees as (
    select b.* from public.campaign_fee_balances b join campaigns c on c.campaign_id=b.campaign_id
    where administrator and (currency_code is null or b.currency=currency_code)
  ), costs as (
    select r.* from public.analytics_recognized_costs r join campaigns c using(campaign_id)
    where administrator and (currency_code is null or r.currency=currency_code)
  ), currencies as (
    select c.currency from campaigns c where currency_code is null or c.currency=currency_code
    union select currency from costs union select currency from fees
  ), budgets as (
    select currency,sum(budget) budget from campaigns group by currency
  ), fee_totals as (
    select currency,sum(amount::numeric) agreed,sum(outstanding::numeric) outstanding,
      sum(paid::numeric) filter(where payment_status='partially_paid') partial_cash,
      count(*) filter(where payment_status='paid') paid_count,
      count(*) filter(where payment_status='unpaid') unpaid_count,
      count(*) filter(where payment_status='partially_paid') partial_count
    from fees where status='approved' group by currency
  ), cost_totals as (
    select currency,sum(amount) spent,sum(amount) filter(where source='expense') expenses,
      sum(amount) filter(where source='payment') cash from costs group by currency
  )
  select jsonb_build_object(
    'scope',scope,'campaign',case when scope='campaign' then (
      select to_jsonb(c)||jsonb_build_object('budget',c.budget::text) from campaigns c
    ) end,
    'campaigns',(select jsonb_build_object('total',count(*),'draft',count(*) filter(where status='draft'),
      'registration_open',count(*) filter(where status='registration_open' and registration_start<=now() and registration_deadline>now()),
      'registration_scheduled',count(*) filter(where status='registration_open' and registration_start>now()),
      'registration_closed',count(*) filter(where effective_status='registration_closed'),
      'in_progress',count(*) filter(where status='in_progress'),'completed',count(*) filter(where status='completed'),
      'cancelled',count(*) filter(where status='cancelled')) from campaigns),
    'creators',case when administrator and scope='platform' then (
      select jsonb_build_object('registered',count(*),'verified',count(*) filter(where p.verified),
        'active',(select count(distinct creator_user_id) from assignments where status in ('in_progress','content_submitted','revision_requested','approved')),
        'participating',(select count(distinct creator_user_id) from assignments where status not in ('completed','cancelled')),
        'completed_assignment',(select count(distinct creator_user_id) from assignments where status='completed'))
      from public.creator_profiles p join public.noor_analytics_creator_dates() r using(user_id)
      where (creator is null or p.user_id=creator) and (since_at is null or r.registered_at>=since_at) and (until_at is null or r.registered_at<until_at)
    ) end,
    'applications',(select jsonb_build_object('total',count(*),'unique_creators',count(distinct a.creator_user_id),
      'pending',count(*) filter(where a.status='pending'),'under_review',count(*) filter(where a.status='under_review'),
      'approved',count(*) filter(where a.status='approved'),'rejected',count(*) filter(where a.status='rejected'),
      'waitlisted',count(*) filter(where a.status='waitlisted'),'withdrawn',count(*) filter(where a.status='withdrawn'),
      'completed',count(*) filter(where a.status='completed'),
      'approval_rate_percent',round(100.0*count(*) filter(where a.status in ('approved','completed'))/nullif(count(*) filter(where a.status in ('approved','completed','rejected')),0),2),
      'rejection_rate_percent',round(100.0*count(*) filter(where a.status='rejected')/nullif(count(*) filter(where a.status in ('approved','completed','rejected')),0),2),
      'application_to_approval_percent',round(100.0*count(*) filter(where f.ever_approved or a.status in ('approved','completed'))/nullif(count(*),0),2),
      'average_review_hours',round(avg(extract(epoch from f.decided_at-a.submitted_at)/3600),2),
      'campaign_views',null) from applications a left join first_decisions f on f.application_id=a.id),
    'assignments',(select jsonb_build_object('total',count(*),'active',count(*) filter(where status not in ('cancelled','completed')),
      'completed',count(*) filter(where status='completed')) from assignments),
    'deliverables',(select jsonb_build_object('total',count(*),'not_started',count(*) filter(where d.status='pending'),
      'in_progress',count(*) filter(where d.status in ('revision_requested','rejected')),
      'submitted',count(*) filter(where d.status='submitted'),'revision_requested',count(*) filter(where d.status='revision_requested'),
      'approved',count(*) filter(where d.status='approved'),'overdue',count(*) filter(where d.overdue),
      'completion_percent',round(100.0*count(*) filter(where d.status='approved')/nullif(count(*),0),2),
      'on_time_submission_percent',round(100.0*count(*) filter(where s.submitted_at<=d.due_at)/nullif(count(s.deliverable_id),0),2),
      'revision_count',(select count(*) from public.campaign_submission_reviews r
        join public.campaign_content_submissions x on x.id=r.submission_id join deliverables t on t.id=x.deliverable_id
        where r.decision='revision_requested'))
      from deliverables d left join first_submissions s on s.deliverable_id=d.id),
    'selection',case when scope='campaign' then public.noor_campaign_applicant_statistics(campaign) end,
    'top_application_campaigns',case when administrator and scope='platform' then coalesce((
      select jsonb_agg(to_jsonb(t) order by t.application_count desc,t.campaign_id) from
      (select campaign_id,count(*) application_count from applications group by campaign_id order by count(*) desc,campaign_id limit 10) t
    ),'[]') end,
    'financial_by_currency',case when administrator and scope <> 'creator' then coalesce((
      select jsonb_agg(jsonb_build_object('currency',k.currency,'budget',b.budget::text,
        'allocated',(coalesce(f.agreed,0)+coalesce(s.expenses,0))::text,'approved_creator_fees',coalesce(f.agreed,0)::text,
        'recognized_expenses',coalesce(s.expenses,0)::text,'creator_cash_paid',coalesce(s.cash,0)::text,
        'actual_spending',coalesce(s.spent,0)::text,'remaining_budget',(b.budget-coalesce(s.spent,0))::text,
        'outstanding_creator_payments',coalesce(f.outstanding,0)::text,'partial_payment_cash',coalesce(f.partial_cash,0)::text,
        'paid_fees',coalesce(f.paid_count,0),'unpaid_fees',coalesce(f.unpaid_count,0),'partially_paid_fees',coalesce(f.partial_count,0),
        'utilized_percent',round(coalesce(s.spent,0)*100/nullif(b.budget,0),2),
        'expense_breakdown',coalesce((select jsonb_object_agg(category,amount::text) from
          (select category,sum(amount) amount from costs where currency=k.currency and source='expense' group by category) e),'{}'))
        order by k.currency)
      from currencies k left join budgets b using(currency) left join fee_totals f using(currency) left join cost_totals s using(currency)
    ),'[]') end,
    'campaign_financials',case when scope='financial' then coalesce((
      select jsonb_agg(public.noor_campaign_financial_report(x.campaign_id) order by x.campaign_id)
      from (select c.campaign_id from campaigns c where currency_code is null or c.currency=currency_code
        order by c.campaign_id limit row_limit offset row_offset) x
    ),'[]') end,
    'creator',case when scope='creator' then (
      select jsonb_build_object('user_id',p.user_id,'full_name',p.full_name,'verified',p.verified,'niche',p.niche)
      from public.creator_profiles p where p.user_id=creator
    ) end,
    'creator_finances',case when scope='creator' then case when administrator then coalesce((
      select jsonb_agg(to_jsonb(f) || jsonb_build_object('payments',(
        select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'amount',p.amount::text,'currency',p.currency,
          'status',p.status,'payment_date',p.payment_date) order by p.payment_date,p.id),'[]'::jsonb)
        from public.campaign_creator_payments p where p.fee_id=f.id
      )) order by f.created_at desc,f.id) from public.campaign_fee_balances f
      where f.creator_user_id=creator and f.status='approved' and (campaign is null or f.campaign_id=campaign)
        and (currency_code is null or f.currency=currency_code)
    ),'[]') else (
      select coalesce(jsonb_agg(f),'[]') from jsonb_array_elements(public.noor_my_financial_records()) f
      where (campaign is null or f->>'campaign_id'=campaign) and (currency_code is null or f->>'currency'=currency_code)
    ) end end,
    'application_history',case when scope='creator' then coalesce((
      select jsonb_agg(to_jsonb(x) order by x.submitted_at desc,x.id) from (
        select id,campaign_id,status,submitted_at from applications order by submitted_at desc,id limit row_limit offset row_offset
      ) x
    ),'[]') end,
    'participation_history',case when scope in ('creator','campaign') then coalesce((
      select jsonb_agg(to_jsonb(x) order by x.assigned_at desc,x.id) from (
        select id,campaign_id,creator_user_id,status,assigned_at,completed_at from assignments order by assigned_at desc,id limit row_limit offset row_offset
      ) x
    ),'[]') end,
    'performance_tracking',case when scope='campaign' then jsonb_build_object('campaign_views_available',false,
      'measurement_count',(select count(*) from public.campaign_performance_measurements m where m.campaign_id=campaign)) end
  ) into result;
  if scope='creator' then
    result := result || jsonb_build_object('creator_financial_totals',coalesce((
      select jsonb_agg(jsonb_build_object('currency',currency,'agreed',agreed::text,
        'paid',paid::text,'outstanding',outstanding::text) order by currency)
      from (
        select f->>'currency' currency,sum((f->>'amount')::numeric) agreed,
          sum((f->>'paid')::numeric) paid,sum((f->>'outstanding')::numeric) outstanding
        from jsonb_array_elements(result->'creator_finances') f group by 1
      ) totals
    ),'[]'));
  end if;
  return result;
end
$$;

revoke all on function public.noor_analytics_report(text,text,uuid,jsonb) from public,anon;
grant execute on function public.noor_analytics_report(text,text,uuid,jsonb) to authenticated;
commit;
