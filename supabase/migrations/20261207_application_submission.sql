begin;

create function public.noor_submit_application(campaign text, account uuid, answers jsonb,
  selections uuid[], attachments text[], rate numeric)
returns public.campaign_applications language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  c public.campaign_details;
  social public.creator_social_accounts;
  application public.campaign_applications;
  q public.campaign_questions;
  value jsonb;
  scalar text;
  path text;
  option_id uuid;
  accepted text[];
  allowed constant text[] := array['image/jpeg','image/png','image/webp','application/pdf'];
  images constant text[] := array['image/jpeg','image/png','image/webp'];
begin
  if public.noor_role() is distinct from 'creator' then raise insufficient_privilege; end if;
  select * into c from public.campaign_details where campaign_id = campaign for update;
  if not found or c.archived_at is not null or c.status <> 'registration_open'
    or c.registration_start > clock_timestamp() or c.registration_deadline <= clock_timestamp() then
    raise sqlstate 'PT409' using message = 'Campaign is not accepting applications';
  end if;
  if exists (select 1 from public.campaign_applications where campaign_id = campaign and creator_user_id = actor) then
    raise sqlstate 'PT409' using message = 'An application already exists';
  end if;
  select * into social from public.creator_social_accounts where id = account
    and creator_user_id = actor and retired_at is null for share;
  if not found then raise sqlstate 'PT422' using message = 'Select one of your active social accounts'; end if;
  if cardinality(c.platforms) > 0 and not exists (
    select 1 from unnest(c.platforms) p where lower(p) = social.platform
  ) then raise sqlstate 'PT422' using message = 'Social account platform is not eligible'; end if;
  if jsonb_typeof(answers) is distinct from 'object'
    or cardinality(selections) > 50 or cardinality(attachments) > 10 then
    raise sqlstate 'PT422' using message = 'Invalid answers or attachment count';
  end if;

  insert into public.campaign_applications
    (campaign_id, creator_user_id, social_account_id, social_account_snapshot, submitted_rate, currency)
  values (campaign, actor, account, to_jsonb(social), rate, c.currency) returning * into application;

  for q in select * from public.campaign_questions where campaign_id = campaign loop
    value := answers->q.id::text;
    answers := answers - q.id::text;
    if value is null or value = 'null'::jsonb then
      if q.required then raise sqlstate 'PT422' using message = 'A required answer is missing', detail = q.id::text; end if;
      continue;
    end if;
    scalar := value #>> '{}';
    case q.kind
      when 'short_text', 'long_text' then
        if jsonb_typeof(value) <> 'string' or length(btrim(scalar)) = 0
          or length(scalar) > coalesce(q.max_length, case when q.kind = 'short_text' then 255 else 5000 end)
          then scalar := null; end if;
      when 'single_choice', 'dropdown' then
        if jsonb_typeof(value) <> 'string' or not coalesce(scalar = any(q.options), false) then scalar := null; end if;
      when 'multiple_choice' then
        if jsonb_typeof(value) <> 'array' then scalar := null;
        elsif jsonb_array_length(value) = 0 or exists (
          select 1 from jsonb_array_elements(value) item
          where jsonb_typeof(item) <> 'string' or not coalesce((item #>> '{}') = any(q.options), false)
        ) then scalar := null; end if;
      when 'number' then
        if jsonb_typeof(value) <> 'number' then scalar := null; end if;
      when 'date' then
        if jsonb_typeof(value) <> 'string' or scalar !~ '^\d{4}-\d{2}-\d{2}$'
          then scalar := null;
        else perform scalar::date; end if;
      when 'url' then
        if jsonb_typeof(value) <> 'string' or scalar !~ '^https?://[^[:space:]]+$'
          or length(scalar) > 2048 then scalar := null; end if;
      when 'file', 'image' then
        accepted := array(select mime from unnest(case when q.kind = 'image' then images else allowed end) mime
          where q.mime_types is null or mime = any(q.mime_types));
        if jsonb_typeof(value) <> 'string' or not public.noor_upload_owned(
          scalar, actor, coalesce(q.max_bytes, 10485760), accepted
        ) then scalar := null;
        else insert into public.campaign_application_files values (application.id, scalar) on conflict do nothing;
        end if;
    end case;
    if scalar is null then raise sqlstate 'PT422' using message = 'Invalid answer', detail = q.id::text; end if;
    insert into public.campaign_application_answers values (application.id, q.id, value);
  end loop;
  if answers <> '{}'::jsonb then raise sqlstate 'PT422' using message = 'Unknown campaign question'; end if;

  foreach option_id in array coalesce(selections, '{}') loop
    if not exists (select 1 from public.campaign_deliverable_options where id = option_id
      and campaign_id = campaign and deadline > clock_timestamp()) then
      raise sqlstate 'PT422' using message = 'Invalid or expired deliverable option';
    end if;
    insert into public.campaign_application_choices values (application.id, option_id);
  end loop;
  foreach path in array coalesce(attachments, '{}') loop
    if not public.noor_upload_owned(path, actor, 10485760, allowed) then
      raise sqlstate 'PT422' using message = 'Invalid supporting document';
    end if;
    insert into public.campaign_application_files values (application.id, path) on conflict do nothing;
  end loop;
  insert into public.campaign_application_status_history (application_id, status) values (application.id, 'pending');
  return application;
end
$$;

create function public.noor_application_transition(target uuid, operation text, next_status text, internal_note text)
returns public.campaign_applications language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  admin boolean := public.noor_role() = 'admin';
  application public.campaign_applications;
  capacity integer;
begin
  if actor is null or (operation <> 'withdraw' and not admin) then raise insufficient_privilege; end if;
  -- Serialize approval and submission for a campaign before locking an individual application.
  select c.max_creators into capacity from public.campaign_details c join public.campaign_applications a
    on a.campaign_id = c.campaign_id where a.id = target for update of c;
  select * into application from public.campaign_applications where id = target for update;
  if not found or (not admin and application.creator_user_id <> actor) then
    raise sqlstate 'PT404' using message = 'Application not found';
  end if;
  if operation = 'withdraw' then
    next_status := 'withdrawn';
    if application.status not in ('pending','under_review','waitlisted') then
      raise sqlstate 'PT409' using message = 'Application can no longer be withdrawn';
    end if;
  elsif operation = 'review' then
    if internal_note is not null then
      insert into public.campaign_application_notes (application_id, author_id, note)
        values (target, actor, internal_note);
    end if;
    if next_status is null or next_status = application.status then return application; end if;
    if not (
      (application.status in ('pending','under_review','waitlisted')
        and next_status in ('under_review','waitlisted','approved','rejected'))
      or (application.status = 'approved' and next_status = 'completed')
    ) then raise sqlstate 'PT409' using message = 'Invalid application transition'; end if;
    if next_status = 'approved' and capacity is not null and (
      select count(*) from public.campaign_applications
      where campaign_id = application.campaign_id and status in ('approved','completed')
    ) >= capacity then raise sqlstate 'PT409' using message = 'Campaign is at capacity'; end if;
  else raise sqlstate 'PT422' using message = 'Unknown application operation';
  end if;
  update public.campaign_applications set status = next_status where id = target returning * into application;
  insert into public.campaign_application_status_history (application_id, status) values (target, next_status);
  return application;
end
$$;

revoke all on function public.noor_submit_application(text,uuid,jsonb,uuid[],text[],numeric),
  public.noor_application_transition(uuid,text,text,text) from public, anon;
grant execute on function public.noor_submit_application(text,uuid,jsonb,uuid[],text[],numeric),
  public.noor_application_transition(uuid,text,text,text) to authenticated;

commit;
