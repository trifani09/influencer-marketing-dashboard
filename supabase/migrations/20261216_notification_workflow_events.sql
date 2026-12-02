begin;

create function public.noor_capture_workflow_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  current_row jsonb := to_jsonb(new);
  previous_row jsonb;
  event_type text;
  category text;
  entity text;
  entity_id text := current_row->>'id';
  campaign text := current_row->>'campaign_id';
  recipient uuid := (current_row->>'creator_user_id')::uuid;
  audience text := 'direct';
  previous_status text;
  next_status text := current_row->>'status';
  event_key text;
begin
  if tg_op='UPDATE' then previous_row:=to_jsonb(old); end if;
  previous_status:=previous_row->>'status';
  if tg_table_name='campaign_details' then
    category:='campaign'; entity:='campaign'; entity_id:=campaign;
    audience:='participants';
    if tg_op='INSERT' then
      event_type:='campaign_created'; audience:=null;
    elsif new.archived_at is distinct from old.archived_at then event_type:='campaign_archived';
    elsif next_status is distinct from previous_status then
      case next_status
        when 'registration_open' then
          if previous_status='draft' then event_type:='campaign_published'; audience:='creators';
          else event_type:='campaign_registration_reopened'; audience:='creators'; end if;
        when 'registration_closed' then
          event_type:='campaign_registration_closed';
          event_key:=concat('closed:',campaign,':',extract(epoch from new.registration_start),':',extract(epoch from new.registration_deadline));
        when 'completed' then event_type:='campaign_completed';
        when 'cancelled' then event_type:='campaign_cancelled';
        else event_type:='campaign_status_changed';
      end case;
    elsif (current_row - array['updated_at','budget']) is distinct from (previous_row - array['updated_at','budget'])
      then event_type:='campaign_details_changed';
    end if;
  elsif tg_table_name='campaign_applications' then
    category:='application'; entity:='application';
    if tg_op='INSERT' then event_type:='application_submitted'; audience:='admins';
    elsif next_status is distinct from previous_status then event_type:='application_'||next_status;
    end if;
  elsif tg_table_name='campaign_assignments' then
    category:='assignment'; entity:='assignment';
    if tg_op='INSERT' then event_type:='assignment_created';
    elsif next_status is distinct from previous_status and next_status in ('approved','completed','cancelled') then
      event_type:=case when next_status='approved' then 'assignment_deliverables_completed'
        else 'assignment_'||next_status end;
    elsif (current_row - array['updated_at','status']) is distinct from (previous_row - array['updated_at','status'])
      then event_type:='assignment_updated';
    end if;
  elsif tg_table_name='campaign_execution_deliverables' then
    category:='deliverable'; entity:='deliverable';
    select a.campaign_id,a.creator_user_id into campaign,recipient from public.campaign_assignments a where a.id=new.assignment_id;
    if tg_op='INSERT' then event_type:='deliverable_assigned';
    elsif (current_row - array['updated_at','status']) is distinct from (previous_row - array['updated_at','status'])
      then event_type:='deliverable_updated';
    end if;
  elsif tg_table_name='campaign_content_submissions' then
    category:='deliverable'; entity:='submission'; audience:='admins';
    select a.campaign_id into campaign from public.campaign_execution_deliverables d
      join public.campaign_assignments a on a.id=d.assignment_id where d.id=new.deliverable_id;
    event_type:='content_submitted';
  elsif tg_table_name='campaign_submission_reviews' then
    category:='deliverable'; entity:='submission'; entity_id:=new.submission_id::text;
    select a.campaign_id,s.creator_user_id into campaign,recipient from public.campaign_content_submissions s
      join public.campaign_execution_deliverables d on d.id=s.deliverable_id
      join public.campaign_assignments a on a.id=d.assignment_id where s.id=new.submission_id;
    next_status:=new.decision;
    event_type:='submission_'||new.decision;
  elsif tg_table_name='campaign_creator_fees' then
    category:='financial'; entity:='creator_fee';
    if next_status='approved' and previous_status is distinct from next_status then event_type:='creator_fee_approved';
    elsif next_status='approved' and new.amount is distinct from old.amount then event_type:='creator_fee_adjusted';
    end if;
  elsif tg_table_name='campaign_creator_payments' then
    category:='financial'; entity:='payment';
    select f.campaign_id,f.creator_user_id into campaign,recipient from public.campaign_creator_fees f where f.id=new.fee_id and f.status='approved';
    if tg_op='INSERT' then event_type:=case when next_status='paid' then 'payment_completed' else 'payment_recorded' end;
    elsif next_status is distinct from previous_status then
      event_type:=case when next_status='paid' then 'payment_completed' else 'payment_status_changed' end;
    end if;
  end if;
  if event_type is null then return new; end if;

  -- Copy only status values to the operational log. Domain audit tables retain sensitive details.
  insert into public.platform_activity(actor_user_id,actor_role,action,entity_type,entity_id,campaign_id,
    description,previous_values,new_values)
  values(auth.uid(),public.noor_role(),event_type,entity,entity_id,campaign,
    initcap(replace(event_type,'_',' ')),
    case when previous_status is not null then jsonb_build_object('status',previous_status) end,
    case when next_status is not null then jsonb_build_object('status',next_status) end);
  if audience is not null and (audience<>'direct' or recipient is not null) then
    perform public.noor_enqueue_notification(coalesce(event_key,gen_random_uuid()::text),
      event_type,category,entity,entity_id,campaign,recipient,audience);
  end if;
  return new;
end
$$;
revoke all on function public.noor_capture_workflow_event() from public,anon,authenticated;

create trigger noor_notify_campaign after insert or update on public.campaign_details
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_application after insert or update of status on public.campaign_applications
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_assignment after insert or update on public.campaign_assignments
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_deliverable after insert or update on public.campaign_execution_deliverables
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_submission after insert on public.campaign_content_submissions
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_review after insert on public.campaign_submission_reviews
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_fee after insert or update on public.campaign_creator_fees
for each row execute function public.noor_capture_workflow_event();
create trigger noor_notify_payment after insert or update on public.campaign_creator_payments
for each row execute function public.noor_capture_workflow_event();

commit;
