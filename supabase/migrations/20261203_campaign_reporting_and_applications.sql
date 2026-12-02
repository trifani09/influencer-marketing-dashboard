begin;

-- Keep display-only legacy dates and spending in the original JSONB record.
insert into public.campaign_details (campaign_id, name, brand, objective, budget, status, updated_at)
select id,
  left(coalesce(nullif(btrim(record->>'name'), ''), id), 200),
  left(coalesce(nullif(btrim(record->>'brand'), ''), 'Unspecified'), 200),
  left(coalesce(nullif(btrim(record->>'goal'), ''), 'Unspecified'), 200),
  case when jsonb_typeof(record->'budget') = 'number' then
    case when (record->>'budget')::numeric between 0 and 99999999999999.99
      then (record->>'budget')::numeric end
  end,
  case lower(btrim(record->>'status'))
    when 'active' then 'in_progress'
    when 'in progress' then 'in_progress'
    when 'completed' then 'completed'
    when 'cancelled' then 'cancelled'
    when 'registration closed' then 'registration_closed'
    else 'draft'
  end,
  updated_at
from public.shared_campaign_records
on conflict (campaign_id) do nothing;

create table public.campaign_applications (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null references public.campaign_details(campaign_id),
  creator_user_id uuid not null references auth.users(id),
  attempt integer not null default 1 check (attempt > 0),
  status text not null default 'pending' check (status in (
    'pending', 'under_review', 'approved', 'rejected', 'waitlisted', 'withdrawn', 'completed'
  )),
  submitted_at timestamptz not null default now(),
  unique (campaign_id, creator_user_id, attempt)
);
create index campaign_applications_creator_idx on public.campaign_applications (creator_user_id);
create index campaign_applications_review_idx on public.campaign_applications (campaign_id, status);

create table public.campaign_application_status_history (
  id bigint generated always as identity primary key,
  application_id uuid not null references public.campaign_applications(id),
  status text not null check (status in (
    'pending', 'under_review', 'approved', 'rejected', 'waitlisted', 'withdrawn', 'completed'
  )),
  recorded_at timestamptz not null default now()
);
create index campaign_application_status_history_application_idx
  on public.campaign_application_status_history (application_id, recorded_at);

alter table public.campaign_applications enable row level security;
alter table public.campaign_application_status_history enable row level security;
revoke all on public.campaign_applications, public.campaign_application_status_history from anon, authenticated;
grant select on public.campaign_applications, public.campaign_application_status_history to authenticated;
create policy noor_read_applications on public.campaign_applications for select to authenticated
  using (creator_user_id = (select auth.uid()) or (select public.noor_role()) = 'admin');
create policy noor_read_application_history on public.campaign_application_status_history for select to authenticated
  using (exists (
    select 1 from public.campaign_applications a where a.id = application_id
  ));

-- Accounting entries are recorded by trusted operators during Phase 1.
create table public.campaign_expenses (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null references public.campaign_details(campaign_id),
  amount numeric(16,2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  payment_reference text not null check (length(btrim(payment_reference)) > 0),
  settled_at timestamptz not null,
  unique (campaign_id, payment_reference)
);
create index campaign_expenses_settled_idx on public.campaign_expenses (campaign_id, currency, settled_at);
alter table public.campaign_expenses enable row level security;
revoke all on public.campaign_expenses from anon, authenticated;
grant select on public.campaign_expenses to authenticated;
create policy noor_admin_read_expenses on public.campaign_expenses for select to authenticated
  using ((select public.noor_role()) = 'admin');

create function public.noor_dashboard_summary() returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  result jsonb;
begin
  if public.noor_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Admin access required';
  end if;
  with active_campaigns as (
    select * from public.campaign_details where archived_at is null
  ), budget_totals as (
    select currency, sum(budget) as total_budget
    from active_campaigns group by currency
  ), utilized as (
    select e.currency, sum(e.amount) as spent
    from public.campaign_expenses e join active_campaigns c using (campaign_id)
    where e.settled_at <= now()
    group by e.currency
  ), currency_totals as (
    select coalesce(b.currency, u.currency) as currency, b.total_budget, coalesce(u.spent, 0) as spent
    from budget_totals b full join utilized u using (currency)
  )
  select jsonb_build_object(
    'total_campaigns', count(*),
    'registration_open', count(*) filter (where status = 'registration_open'
      and registration_start <= now() and registration_deadline > now()),
    'in_progress', count(*) filter (where status = 'in_progress'),
    'completed', count(*) filter (where status = 'completed'),
    'budget_by_currency', coalesce((select jsonb_agg(jsonb_build_object(
      'currency', currency, 'total_budget', total_budget::text, 'spent', spent::text,
      'utilized_percent', round(spent * 100 / nullif(total_budget, 0), 2)
    ) order by currency) from currency_totals), '[]'::jsonb)
  ) into result from active_campaigns;
  return result;
end
$$;
revoke all on function public.noor_dashboard_summary() from public;
grant execute on function public.noor_dashboard_summary() to authenticated;

commit;
