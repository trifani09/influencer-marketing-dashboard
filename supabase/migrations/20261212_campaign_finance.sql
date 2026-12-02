begin;

alter table public.campaign_expenses
  alter column payment_reference drop not null,
  alter column settled_at drop not null,
  add column category text not null default 'legacy',
  add column description text,
  add column expense_date date,
  add column vendor text,
  add column document_path text,
  add column recorded_by uuid references auth.users(id),
  add column status text not null default 'approved' check (status in ('draft','approved','cancelled')),
  add column created_at timestamptz not null default now(),
  add column updated_at timestamptz not null default now();
alter table public.campaign_expenses alter column status set default 'draft';

create table public.campaign_creator_fees (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.campaign_applications(id),
  campaign_id text not null references public.campaign_details(campaign_id),
  creator_user_id uuid not null references auth.users(id),
  assignment_id uuid references public.campaign_assignments(id),
  sow_option_id uuid references public.campaign_deliverable_options(id),
  deliverable_id uuid references public.campaign_execution_deliverables(id),
  amount numeric(16,2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  description text not null check (length(btrim(description)) between 1 and 2000),
  status text not null default 'draft' check (status in ('draft','approved','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index noor_fee_campaign_idx on public.campaign_creator_fees(campaign_id,status,id);
create index noor_fee_creator_idx on public.campaign_creator_fees(creator_user_id,id);
create unique index noor_fee_sow_unique on public.campaign_creator_fees(application_id,sow_option_id)
  where sow_option_id is not null and status <> 'cancelled';
create unique index noor_fee_deliverable_unique on public.campaign_creator_fees(deliverable_id)
  where deliverable_id is not null and status <> 'cancelled';

create table public.campaign_creator_payments (
  id uuid primary key default gen_random_uuid(),
  fee_id uuid not null references public.campaign_creator_fees(id),
  amount numeric(16,2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  payment_reference text not null check (length(btrim(payment_reference)) between 1 and 200),
  payment_date date not null,
  payment_method text not null check (length(btrim(payment_method)) between 1 and 100),
  status text not null default 'pending' check (status in ('pending','paid','cancelled')),
  document_path text,
  recorded_by uuid not null references auth.users(id),
  notes text check (length(notes) <= 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (fee_id,payment_reference)
);

create table public.campaign_financial_history (
  id bigint generated always as identity primary key,
  campaign_id text not null references public.campaign_details(campaign_id),
  record_type text not null,
  record_id text not null,
  action text not null,
  previous_value jsonb,
  new_value jsonb not null,
  actor_user_id uuid,
  recorded_at timestamptz not null default now(),
  reason text
);
create index noor_finance_history_idx on public.campaign_financial_history(campaign_id,id desc);
create index noor_finance_record_history_idx on public.campaign_financial_history(record_type,record_id,id desc);

do $$
declare relation text;
begin
  foreach relation in array array['campaign_creator_fees','campaign_creator_payments','campaign_financial_history'] loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from anon, authenticated', relation);
    execute format('grant select on public.%I to authenticated', relation);
    execute format('create policy noor_finance_admin_read on public.%I for select to authenticated using ((select public.noor_role()) = ''admin'')', relation);
  end loop;
end
$$;

create function public.noor_audit_finance() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  previous jsonb;
  current_value jsonb := to_jsonb(new);
  campaign text := current_value->>'campaign_id';
  kind text := tg_argv[0];
begin
  if tg_op = 'UPDATE' then previous := to_jsonb(old); end if;
  if kind = 'budget' then
    current_value := jsonb_build_object('budget',new.budget::text,'currency',new.currency);
    if tg_op = 'UPDATE' then previous := jsonb_build_object('budget',old.budget::text,'currency',old.currency); end if;
    if current_value is not distinct from previous then return new; end if;
  elsif kind = 'payment' then
    select f.campaign_id into campaign from public.campaign_creator_fees f where f.id = new.fee_id;
  end if;
  if kind <> 'budget' then
    current_value := jsonb_set(current_value,'{amount}',to_jsonb(current_value->>'amount'));
    if previous is not null then previous := jsonb_set(previous,'{amount}',to_jsonb(previous->>'amount')); end if;
  end if;
  insert into public.campaign_financial_history(campaign_id,record_type,record_id,action,previous_value,new_value,actor_user_id,reason)
  values (campaign,kind,coalesce(current_value->>'id',campaign),
    case when previous is null then 'created'
      when previous->>'status' is distinct from current_value->>'status' then current_value->>'status'
      else 'updated' end,
    previous,current_value,auth.uid(),nullif(current_setting('noor.finance_reason',true),''));
  return new;
end
$$;
revoke all on function public.noor_audit_finance() from public, anon, authenticated;
create trigger noor_budget_audit after insert or update of budget,currency on public.campaign_details
  for each row execute function public.noor_audit_finance('budget');
create trigger noor_fee_audit after insert or update on public.campaign_creator_fees
  for each row execute function public.noor_audit_finance('fee');
create trigger noor_expense_audit after insert or update on public.campaign_expenses
  for each row execute function public.noor_audit_finance('expense');
create trigger noor_payment_audit after insert or update on public.campaign_creator_payments
  for each row execute function public.noor_audit_finance('payment');

create function public.noor_finance_currency_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.currency <> old.currency and (
    exists(select 1 from public.campaign_creator_fees where campaign_id = old.campaign_id)
    or exists(select 1 from public.campaign_expenses where campaign_id = old.campaign_id)
  ) then raise sqlstate 'PT409' using message = 'Campaign currency is locked after financial activity'; end if;
  return new;
end
$$;
revoke all on function public.noor_finance_currency_guard() from public, anon, authenticated;
create trigger noor_currency_guard before update of currency on public.campaign_details
  for each row execute function public.noor_finance_currency_guard();

commit;
