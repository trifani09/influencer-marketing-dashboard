begin;

-- Legacy campaigns have no reliable creation timestamp. Leave it unknown.
alter table public.campaign_details add column created_at timestamptz;
update public.campaign_details c set created_at=h.created_at
from (select campaign_id,min(recorded_at) created_at from public.campaign_financial_history
      where record_type='budget' and action='created' group by campaign_id) h
where c.campaign_id=h.campaign_id;
alter table public.campaign_details alter column created_at set default now();
create index noor_campaign_created_idx on public.campaign_details(created_at) where created_at is not null;
create index noor_applications_date_idx on public.campaign_applications(submitted_at,campaign_id);
create index noor_applications_creator_date_idx on public.campaign_applications(creator_user_id,submitted_at);
create index noor_assignment_campaign_idx on public.campaign_assignments(campaign_id,assigned_at);
create index noor_approval_trend_idx on public.campaign_application_status_history(recorded_at,application_id) where status='approved';
create index noor_review_trend_idx on public.campaign_submission_reviews(reviewed_at,submission_id) where decision='approved';
create index noor_paid_payment_date_idx on public.campaign_creator_payments(payment_date,fee_id) where status='paid';

create view public.analytics_recognized_costs with (security_invoker=true) as
select e.campaign_id,e.currency,e.amount,e.settled_at as recognized_at,'expense'::text as source,e.category
from public.campaign_expenses e where e.status='approved' and e.settled_at<=now()
union all
select f.campaign_id,p.currency,p.amount,p.payment_date::timestamp at time zone 'UTC','payment',null
from public.campaign_creator_payments p join public.campaign_creator_fees f on f.id=p.fee_id
where p.status='paid';
revoke all on public.analytics_recognized_costs from anon,authenticated;
grant select on public.analytics_recognized_costs to authenticated;

create function public.noor_analytics_creator_dates()
returns table(user_id uuid,registered_at timestamptz)
language sql stable security definer set search_path='' as $$
  select p.user_id,u.created_at from public.creator_profiles p join auth.users u on u.id=p.user_id
  where auth.uid() is not null and (p.user_id=auth.uid() or public.noor_role()='admin')
$$;
revoke all on function public.noor_analytics_creator_dates() from public,anon;
grant execute on function public.noor_analytics_creator_dates() to authenticated;

-- Reserved for provider or reviewed manual measurements with explicit provenance.
-- No ingestion or fabricated measurements are added in this phase.
create table public.campaign_performance_measurements (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null references public.campaign_details(campaign_id),
  submission_id uuid references public.campaign_content_submissions(id),
  metric text not null check(metric in ('impressions','reach','clicks','engagements','conversions')),
  value bigint not null check(value>=0),
  source text not null check(length(btrim(source))>0),
  external_reference text,
  measured_at timestamptz not null,
  recorded_at timestamptz not null default now()
);
create index noor_campaign_measurement_date on public.campaign_performance_measurements(campaign_id,metric,measured_at);
alter table public.campaign_performance_measurements enable row level security;
revoke all on public.campaign_performance_measurements from anon,authenticated;
grant select on public.campaign_performance_measurements to authenticated;
create policy noor_admin_measurements on public.campaign_performance_measurements for select to authenticated
using ((select public.noor_role())='admin');

commit;
