begin;

create or replace function public.noor_execution_upload_visible(path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and (
    split_part(path, '/', 1) = auth.uid()::text or (
      public.noor_role() = 'admin' and (
        exists (select 1 from public.campaign_submission_files f where f.object_path = path)
        or exists (select 1 from public.campaign_expenses e where e.document_path = path)
        or exists (select 1 from public.campaign_creator_payments p where p.document_path = path)
      )
    )
  )
$$;

create function public.noor_finance_amount(value jsonb, allow_zero boolean)
returns numeric language plpgsql immutable set search_path = '' as $$
declare raw text := value #>> '{}';
begin
  if raw is null or raw !~ '^[0-9]{1,14}(\.[0-9]{1,2})?$' or (not allow_zero and raw::numeric = 0)
    then raise sqlstate 'PT422' using message = 'Provide a valid decimal amount'; end if;
  return raw::numeric;
end
$$;
revoke all on function public.noor_finance_amount(jsonb,boolean) from public, anon, authenticated;

create function public.noor_write_finance(campaign text, kind text, target uuid, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  c public.campaign_details;
  f public.campaign_creator_fees;
  p public.campaign_creator_payments;
  e public.campaign_expenses;
  a public.campaign_applications;
  d public.campaign_execution_deliverables;
  assignment uuid;
  selected_option uuid;
  task_id uuid;
  actor uuid := auth.uid();
  desired text := payload->>'status';
  reason text := nullif(btrim(payload->>'reason'),'');
  document text := payload->>'document_path';
  value numeric;
  reserved numeric;
  currency_code text;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  if jsonb_typeof(payload) is distinct from 'object' or length(reason) > 4000
    then raise sqlstate 'PT422' using message = 'Invalid financial request'; end if;
  perform set_config('noor.finance_reason',coalesce(reason,''),true);
  select * into c from public.campaign_details where campaign_id = campaign for update;
  if not found then raise sqlstate 'PT404' using message = 'Campaign not found'; end if;
  currency_code := coalesce(payload->>'currency',c.currency);
  if kind <> 'budget' and currency_code <> c.currency
    then raise sqlstate 'PT422' using message = 'Use the campaign currency'; end if;
  if document is not null and not public.noor_execution_upload_valid(document,actor,true)
    then raise sqlstate 'PT422' using message = 'Invalid financial document'; end if;

  if kind = 'budget' then
    if payload ? 'budget' and payload->'budget' <> 'null'::jsonb
      then value := public.noor_finance_amount(payload->'budget',true); end if;
    update public.campaign_details set budget = case when payload ? 'budget' then value else budget end,
      currency = currency_code, updated_at = now() where campaign_id = campaign returning * into c;
    return jsonb_build_object('campaign_id',campaign,'budget',c.budget::text,'currency',c.currency);
  end if;

  if kind = 'fee' then
    if target is null then
      select * into a from public.campaign_applications where id = (payload->>'application_id')::uuid
        and campaign_id = campaign and status in ('approved','completed') for share;
      if not found then raise sqlstate 'PT422' using message = 'Select an approved application'; end if;
      select id into assignment from public.campaign_assignments where application_id = a.id;
      selected_option := (payload->>'sow_option_id')::uuid;
      task_id := (payload->>'deliverable_id')::uuid;
      if task_id is not null then
        select * into d from public.campaign_execution_deliverables where id = task_id and assignment_id = assignment;
        if not found or (selected_option is not null and selected_option is distinct from d.sow_option_id)
          then raise sqlstate 'PT422' using message = 'Deliverable does not belong to the approved application'; end if;
        selected_option := d.sow_option_id;
      end if;
      if selected_option is not null and not exists(select 1 from public.campaign_application_choices
        where application_id=a.id and option_id = selected_option)
        then raise sqlstate 'PT422' using message = 'SOW option was not selected'; end if;
      insert into public.campaign_creator_fees(application_id,campaign_id,creator_user_id,assignment_id,sow_option_id,deliverable_id,
        amount,currency,description)
      values(a.id,campaign,a.creator_user_id,assignment,selected_option,task_id,
        public.noor_finance_amount(payload->'amount',false),c.currency,payload->>'description') returning * into f;
    else
      select * into f from public.campaign_creator_fees where id=target and campaign_id=campaign;
      if not found then raise sqlstate 'PT404' using message = 'Fee not found'; end if;
      value := case when payload ? 'amount' then public.noor_finance_amount(payload->'amount',false) else f.amount end;
      desired := coalesce(desired,f.status);
      select coalesce(sum(amount),0) into reserved from public.campaign_creator_payments
        where fee_id=f.id and status in ('pending','paid');
      if f.status='cancelled' or desired not in (f.status,'approved','cancelled')
        or value < reserved or (desired='cancelled' and reserved>0)
        or (f.status='approved' and (value<>f.amount or desired<>f.status) and reason is null)
        then raise sqlstate 'PT409' using message = 'Fee change conflicts with existing commitments or requires a reason'; end if;
      if f.status='draft' and desired='approved' then
        perform 1 from public.campaign_applications where id=f.application_id and status in ('approved','completed') for share;
        if not found then raise sqlstate 'PT409' using message = 'Application is no longer selected'; end if;
      end if;
      update public.campaign_creator_fees set amount=value,status=desired,
        description=coalesce(payload->>'description',description),updated_at=now() where id=target returning * into f;
    end if;
    return to_jsonb(f) || jsonb_build_object('amount',f.amount::text);
  end if;

  if kind = 'expense' then
    if target is null then
      if coalesce(payload->>'category','') not in ('production','advertising','transportation','product_seeding','event','agency_operations','other')
        or coalesce(length(btrim(payload->>'description')),0) not between 1 and 2000
        or payload->>'expense_date' is null
        then raise sqlstate 'PT422' using message = 'Expense category, description and date are required'; end if;
      insert into public.campaign_expenses(campaign_id,amount,currency,category,description,expense_date,vendor,document_path,recorded_by)
      values(campaign,public.noor_finance_amount(payload->'amount',false),c.currency,payload->>'category',
        payload->>'description',(payload->>'expense_date')::date,payload->>'vendor',document,actor) returning * into e;
    else
      select * into e from public.campaign_expenses where id=target and campaign_id=campaign;
      if not found then raise sqlstate 'PT404' using message = 'Expense not found'; end if;
      desired := coalesce(desired,e.status);
      if e.status='cancelled' or desired not in (e.status,'approved','cancelled')
        or (desired='cancelled' and reason is null)
        or (e.status='approved' and payload ?| array['amount','category','description','expense_date','vendor','document_path'])
        then raise sqlstate 'PT409' using message = 'Approved expenses require a cancellation reason and replacement'; end if;
      if (payload ? 'category' and coalesce(payload->>'category','') not in
        ('production','advertising','transportation','product_seeding','event','agency_operations','other'))
        or (payload ? 'description' and coalesce(length(btrim(payload->>'description')),0) not between 1 and 2000)
        or (payload ? 'expense_date' and payload->>'expense_date' is null)
        then raise sqlstate 'PT422' using message = 'Invalid expense details'; end if;
      update public.campaign_expenses set status=desired,
        amount=case when payload ? 'amount' then public.noor_finance_amount(payload->'amount',false) else amount end,
        category=coalesce(payload->>'category',category),description=coalesce(payload->>'description',description),
        expense_date=coalesce((payload->>'expense_date')::date,expense_date),
        vendor=case when payload ? 'vendor' then payload->>'vendor' else vendor end,
        document_path=case when payload ? 'document_path' then document else document_path end,
        settled_at=case when desired='approved' then coalesce(settled_at,now()) else settled_at end,
        updated_at=now() where id=target returning * into e;
    end if;
    return to_jsonb(e) || jsonb_build_object('amount',e.amount::text);
  end if;

  if kind = 'payment' then
    if target is null then
      select * into f from public.campaign_creator_fees where id=(payload->>'fee_id')::uuid
        and campaign_id=campaign and status='approved';
      if not found then raise sqlstate 'PT422' using message = 'Select an approved fee'; end if;
      value := public.noor_finance_amount(payload->'amount',false);
      select coalesce(sum(amount),0) into reserved from public.campaign_creator_payments
        where fee_id=f.id and status in ('pending','paid');
      desired := coalesce(desired,'pending');
      if value+reserved>f.amount then raise sqlstate 'PT409' using message = 'Payment exceeds unreserved payable amount'; end if;
      if desired not in ('pending','paid') or (desired='paid' and (payload->>'payment_date')::date > (now() at time zone 'UTC')::date)
        then raise sqlstate 'PT422' using message = 'Invalid initial payment status or date'; end if;
      insert into public.campaign_creator_payments(fee_id,amount,currency,payment_reference,payment_date,payment_method,status,document_path,recorded_by,notes)
      values(f.id,value,f.currency,btrim(payload->>'payment_reference'),(payload->>'payment_date')::date,payload->>'payment_method',
        desired,document,actor,payload->>'notes') returning * into p;
    else
      select x.* into p from public.campaign_creator_payments x join public.campaign_creator_fees y on y.id=x.fee_id
        where x.id=target and y.campaign_id=campaign;
      if not found then raise sqlstate 'PT404' using message = 'Payment not found'; end if;
      if p.status <> 'pending' or desired is null or desired not in ('paid','cancelled')
        or (desired='cancelled' and reason is null)
        or (desired='paid' and coalesce((payload->>'payment_date')::date,p.payment_date) > (now() at time zone 'UTC')::date)
        then raise sqlstate 'PT409' using message = 'Invalid payment transition'; end if;
      update public.campaign_creator_payments set status=desired,updated_at=now(),
        payment_date=coalesce((payload->>'payment_date')::date,payment_date),
        document_path=coalesce(document,document_path),notes=coalesce(payload->>'notes',notes)
      where id=target returning * into p;
    end if;
    return to_jsonb(p) || jsonb_build_object('amount',p.amount::text);
  end if;
  raise sqlstate 'PT422' using message = 'Unknown financial record type';
end
$$;

revoke all on function public.noor_write_finance(text,text,uuid,jsonb) from public, anon;
grant execute on function public.noor_write_finance(text,text,uuid,jsonb) to authenticated;
commit;
