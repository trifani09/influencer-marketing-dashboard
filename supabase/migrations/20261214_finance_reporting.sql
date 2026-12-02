begin;

create view public.campaign_fee_balances with (security_invoker = true) as
select f.id,f.campaign_id,f.creator_user_id,f.application_id,f.assignment_id,f.deliverable_id,f.sow_option_id,
  f.amount::text as amount,f.currency,f.description,f.status,f.created_at,f.updated_at,
  coalesce(p.paid,0)::text as paid,coalesce(p.pending,0)::text as pending,
  (case when f.status='approved' then f.amount-coalesce(p.paid,0) else 0 end)::text as outstanding,
  case when f.status <> 'approved' then f.status
    when p.paid=f.amount then 'paid' when p.paid>0 then 'partially_paid' else 'unpaid' end as payment_status
from public.campaign_creator_fees f left join lateral (
  select sum(amount) filter(where status='paid') as paid,sum(amount) filter(where status='pending') as pending
  from public.campaign_creator_payments p where p.fee_id=f.id
) p on true;
revoke all on public.campaign_fee_balances from anon,authenticated;
grant select on public.campaign_fee_balances to authenticated;

create function public.noor_my_financial_records()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f) || jsonb_build_object('payments',(
    select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'amount',p.amount::text,'status',p.status,
      'payment_date',p.payment_date,'currency',p.currency) order by p.payment_date,p.id),'[]'::jsonb)
    from public.campaign_creator_payments p where p.fee_id=f.id
  )) order by f.created_at desc,f.id),'[]'::jsonb)
  from public.campaign_fee_balances f
  where auth.uid() is not null and f.creator_user_id=auth.uid() and f.status='approved'
$$;
revoke all on function public.noor_my_financial_records() from public,anon;
grant execute on function public.noor_my_financial_records() to authenticated;

create function public.noor_campaign_financial_report(campaign text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  c public.campaign_details;
  fees numeric;
  paid numeric;
  pending numeric;
  expenses numeric;
  allocated numeric;
  spent numeric;
  breakdown jsonb;
  fee_breakdown jsonb;
  foreign_expenses jsonb;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  select * into c from public.campaign_details where campaign_id=campaign;
  if not found then raise sqlstate 'PT404' using message = 'Campaign not found'; end if;
  select coalesce(sum(amount::numeric),0),coalesce(sum(b.paid::numeric),0),coalesce(sum(b.pending::numeric),0)
    into fees,paid,pending from public.campaign_fee_balances b where campaign_id=campaign and status='approved' and currency=c.currency;
  select coalesce(sum(amount),0) into expenses from public.campaign_expenses
    where campaign_id=campaign and status='approved' and currency=c.currency and settled_at<=now();
  select coalesce(jsonb_object_agg(category,total::text),'{}'::jsonb) into breakdown from (
    select category,sum(amount) total from public.campaign_expenses
    where campaign_id=campaign and status='approved' and currency=c.currency and settled_at<=now() group by category
  ) groups;
  select coalesce(jsonb_object_agg(payment_status,jsonb_build_object('count',count,'agreed',agreed::text,
    'paid',settled::text,'outstanding',unpaid::text)),'{}'::jsonb) into fee_breakdown from (
    select payment_status,count(*),sum(amount::numeric) agreed,sum(b.paid::numeric) settled,sum(outstanding::numeric) unpaid
    from public.campaign_fee_balances b where campaign_id=campaign and status='approved' and currency=c.currency group by payment_status
  ) groups;
  select coalesce(jsonb_object_agg(currency,total::text),'{}'::jsonb) into foreign_expenses from (
    select currency,sum(amount) total from public.campaign_expenses where campaign_id=campaign and status='approved'
      and settled_at<=now() and currency<>c.currency group by currency
  ) groups;
  allocated := fees+expenses;
  spent := expenses+paid;
  return jsonb_build_object('campaign_id',campaign,'currency',c.currency,'budget',c.budget::text,
    'allocated',allocated::text,'approved_creator_fees',fees::text,'approved_expenses',expenses::text,
    'creator_cash_paid',paid::text,'creator_payments_pending',pending::text,'actual_spending',spent::text,
    'remaining_budget',(c.budget-spent)::text,'outstanding_creator_payments',(fees-paid)::text,
    'budget_status',case when c.budget is not null and allocated>c.budget then 'over_budget'
      when allocated=0 then 'not_allocated' when c.budget is null or allocated<c.budget then 'partially_allocated'
      else 'fully_allocated' end,
    'expense_breakdown',breakdown,'payment_progress',fee_breakdown,'other_currency_expenses',foreign_expenses);
end
$$;
revoke all on function public.noor_campaign_financial_report(text) from public,anon;
grant execute on function public.noor_campaign_financial_report(text) to authenticated;

create or replace function public.noor_dashboard_summary() returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  return (
    with active as (select * from public.campaign_details where archived_at is null),
    budgets as (select currency,sum(budget) total from active group by currency),
    costs as (
      select e.currency,e.amount from public.campaign_expenses e join active a using(campaign_id)
        where e.status='approved' and e.settled_at<=now()
      union all
      select p.currency,p.amount from public.campaign_creator_payments p
        join public.campaign_creator_fees f on f.id=p.fee_id join active a on a.campaign_id=f.campaign_id
        where p.status='paid'
    ), utilization as (select currency,sum(amount) spent from costs group by currency),
    totals as (select coalesce(b.currency,u.currency) currency,b.total,coalesce(u.spent,0) spent
      from budgets b full join utilization u using(currency))
    select jsonb_build_object('total_campaigns',count(*),
      'registration_open',count(*) filter(where status='registration_open' and registration_start<=now() and registration_deadline>now()),
      'in_progress',count(*) filter(where status='in_progress'),
      'completed',count(*) filter(where status='completed'),
      'budget_by_currency',coalesce((select jsonb_agg(jsonb_build_object(
        'currency',currency,'total_budget',total::text,'spent',spent::text,
        'utilized_percent',round(spent*100/nullif(total,0),2)) order by currency) from totals),'[]'::jsonb))
    from active
  );
end
$$;
commit;
