begin;

create function public.noor_refresh_assignment(target uuid)
returns void language sql security definer set search_path = '' as $$
  update public.campaign_assignments a set status = case
    when exists (select 1 from public.campaign_execution_deliverables d where d.assignment_id = a.id and d.status = 'revision_requested')
      then 'revision_requested'
    when exists (select 1 from public.campaign_execution_deliverables d where d.assignment_id = a.id and d.status = 'submitted')
      then 'content_submitted'
    when exists (select 1 from public.campaign_execution_deliverables d where d.assignment_id = a.id)
      and not exists (select 1 from public.campaign_execution_deliverables d where d.assignment_id = a.id and d.status <> 'approved')
      then 'approved'
    when a.status = 'not_started' then 'not_started'
    else 'in_progress'
  end, updated_at = now()
  where a.id = target and a.status not in ('cancelled','completed')
$$;
revoke all on function public.noor_refresh_assignment(uuid) from public, anon, authenticated;

create function public.noor_save_assignment(target uuid, application uuid, changes jsonb)
returns public.campaign_assignments language plpgsql security definer set search_path = '' as $$
declare
  selected public.campaign_applications;
  result public.campaign_assignments;
  desired text := changes->>'status';
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  if target is null then
    perform 1 from public.campaign_details c where c.campaign_id =
      (select a.campaign_id from public.campaign_applications a where a.id = application)
      and c.archived_at is null and c.status not in ('completed','cancelled') for update;
    if not found then raise sqlstate 'PT409' using message = 'Campaign is unavailable for assignments'; end if;
    select * into selected from public.campaign_applications where id = application for update;
    if not found or selected.status <> 'approved' then
      raise sqlstate 'PT409' using message = 'An approved application is required';
    end if;
    insert into public.campaign_assignments(application_id, campaign_id, creator_user_id, starts_at, due_at)
    values (selected.id, selected.campaign_id, selected.creator_user_id,
      (changes->>'starts_at')::timestamptz, (changes->>'due_at')::timestamptz) returning * into result;
    insert into public.campaign_execution_deliverables
      (assignment_id, sow_option_id, title, instructions, platform, content_type, quantity, due_at)
    select result.id, o.id, left(o.description, 200), o.description, o.platform, 'unspecified', o.quantity, o.deadline
    from public.campaign_application_choices x join public.campaign_deliverable_options o on o.id = x.option_id
    where x.application_id = selected.id;
  else
    select * into result from public.campaign_assignments where id = target for update;
    if not found then raise sqlstate 'PT404' using message = 'Assignment not found'; end if;
    if desired is not null and desired <> result.status and not (
      (desired = 'cancelled' and result.status <> 'completed')
      or (desired = 'in_progress' and result.status = 'not_started')
      or (desired = 'completed' and result.status = 'approved')
    ) then raise sqlstate 'PT409' using message = 'Invalid assignment transition'; end if;
    update public.campaign_assignments set status = coalesce(desired, status),
      starts_at = case when changes ? 'starts_at' then (changes->>'starts_at')::timestamptz else starts_at end,
      due_at = case when changes ? 'due_at' then (changes->>'due_at')::timestamptz else due_at end,
      completed_at = case when desired = 'completed' then coalesce(completed_at, now()) else completed_at end,
      updated_at = now() where id = target returning * into result;
  end if;
  if changes ? 'admin_note' then
    if changes->>'admin_note' is null then
      delete from public.campaign_assignment_notes where assignment_id = result.id;
    else
      insert into public.campaign_assignment_notes(assignment_id,note,updated_by)
        values (result.id, changes->>'admin_note', auth.uid())
      on conflict (assignment_id) do update
        set note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
    end if;
  end if;
  return result;
end
$$;

create function public.noor_save_execution_deliverable(assignment uuid, target uuid, changes jsonb)
returns public.campaign_execution_deliverables language plpgsql security definer set search_path = '' as $$
declare
  a public.campaign_assignments;
  d public.campaign_execution_deliverables;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  select * into a from public.campaign_assignments where id = coalesce(assignment,
    (select assignment_id from public.campaign_execution_deliverables where id = target)) for update;
  if not found then raise sqlstate 'PT404' using message = 'Assignment not found'; end if;
  if a.status in ('completed','cancelled') then raise sqlstate 'PT409' using message = 'Assignment is closed'; end if;
  if target is not null then
    select * into d from public.campaign_execution_deliverables where id = target and assignment_id = a.id;
    if not found then raise sqlstate 'PT404' using message = 'Deliverable not found'; end if;
    if d.status in ('submitted','approved') then
      raise sqlstate 'PT409' using message = 'Deliverable is awaiting review or already approved';
    end if;
  end if;
  d := jsonb_populate_record(d, changes - array['id','assignment_id','sow_option_id','status','created_at','updated_at']);
  if target is null then
    insert into public.campaign_execution_deliverables(assignment_id,title,instructions,platform,content_type,quantity,due_at)
    values (a.id,d.title,d.instructions,d.platform,d.content_type,coalesce(d.quantity,1),d.due_at) returning * into d;
  else
    update public.campaign_execution_deliverables set title=d.title,instructions=d.instructions,platform=d.platform,
      content_type=d.content_type,quantity=d.quantity,due_at=d.due_at,updated_at=now()
    where id=target returning * into d;
  end if;
  perform public.noor_refresh_assignment(a.id);
  return d;
end
$$;

create function public.noor_submit_content(target uuid, payload jsonb)
returns public.campaign_content_submissions language plpgsql security definer set search_path = '' as $$
declare
  a public.campaign_assignments;
  d public.campaign_execution_deliverables;
  s public.campaign_content_submissions;
  content_path text := payload->>'content_path';
  proof_path text := payload->>'proof_path';
  link text := payload->>'content_url';
  version_number integer;
begin
  if public.noor_role() is distinct from 'creator' then raise insufficient_privilege; end if;
  select * into a from public.campaign_assignments where creator_user_id = auth.uid() and id =
    (select assignment_id from public.campaign_execution_deliverables where id = target) for update;
  if not found then raise sqlstate 'PT404' using message = 'Deliverable not found'; end if;
  select * into d from public.campaign_execution_deliverables where id = target;
  if a.status in ('completed','cancelled') or d.status not in ('pending','revision_requested','rejected')
    or not exists (select 1 from public.campaign_applications x where x.id = a.application_id and x.status in ('approved','completed'))
  then raise sqlstate 'PT409' using message = 'Deliverable is not accepting submissions'; end if;
  if (link is null and content_path is null)
    or (content_path is not null and not public.noor_execution_upload_valid(content_path, auth.uid(), false))
    or (proof_path is not null and not public.noor_execution_upload_valid(proof_path, auth.uid(), true))
  then raise sqlstate 'PT422' using message = 'Provide valid content and proof paths'; end if;
  select coalesce(max(version),0)+1 into version_number from public.campaign_content_submissions where deliverable_id = target;
  insert into public.campaign_content_submissions(deliverable_id, creator_user_id, version, platform, content_url,
    caption, scheduled_at, published_at, notes)
  values (d.id,auth.uid(),version_number,d.platform,link,payload->>'caption',
    (payload->>'scheduled_at')::timestamptz,(payload->>'published_at')::timestamptz,payload->>'notes') returning * into s;
  if content_path is not null then insert into public.campaign_submission_files values (s.id,'content',content_path); end if;
  if proof_path is not null then insert into public.campaign_submission_files values (s.id,'proof',proof_path); end if;
  update public.campaign_execution_deliverables set status='submitted',updated_at=now() where id=d.id;
  perform public.noor_refresh_assignment(a.id);
  return s;
end
$$;

create function public.noor_review_content(target uuid, outcome text, remarks text)
returns public.campaign_submission_reviews language plpgsql security definer set search_path = '' as $$
declare
  a public.campaign_assignments;
  s public.campaign_content_submissions;
  result public.campaign_submission_reviews;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  select * into a from public.campaign_assignments where id = (
    select d.assignment_id from public.campaign_execution_deliverables d
    join public.campaign_content_submissions x on x.deliverable_id=d.id where x.id=target
  ) for update;
  if not found then raise sqlstate 'PT404' using message = 'Submission not found'; end if;
  select * into s from public.campaign_content_submissions where id=target;
  if a.status in ('completed','cancelled') or s.status <> 'submitted'
    or not exists (select 1 from public.campaign_applications x where x.id = a.application_id and x.status in ('approved','completed')) then
    raise sqlstate 'PT409' using message = 'Submission is no longer awaiting review';
  end if;
  insert into public.campaign_submission_reviews(submission_id,admin_user_id,decision,feedback)
    values (s.id,auth.uid(),outcome,remarks) returning * into result;
  update public.campaign_content_submissions set status=outcome where id=s.id;
  update public.campaign_execution_deliverables set status=outcome,updated_at=now() where id=s.deliverable_id;
  perform public.noor_refresh_assignment(a.id);
  return result;
end
$$;

revoke all on function public.noor_save_assignment(uuid,uuid,jsonb), public.noor_save_execution_deliverable(uuid,uuid,jsonb),
  public.noor_submit_content(uuid,jsonb), public.noor_review_content(uuid,text,text) from public, anon;
grant execute on function public.noor_save_assignment(uuid,uuid,jsonb), public.noor_save_execution_deliverable(uuid,uuid,jsonb),
  public.noor_submit_content(uuid,jsonb), public.noor_review_content(uuid,text,text) to authenticated;

commit;
