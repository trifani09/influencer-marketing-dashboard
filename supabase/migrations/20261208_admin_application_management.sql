begin;

alter table public.campaign_application_status_history
  add column previous_status text,
  add column actor_user_id uuid;
alter table public.campaign_application_status_history alter column actor_user_id set default auth.uid();
-- Earlier events have no reliable recorded actor. Recover only the previous status.
with events as (
  select id, lag(status) over (partition by application_id order by recorded_at, id) as previous
  from public.campaign_application_status_history
)
update public.campaign_application_status_history h
set previous_status = events.previous from events where events.id = h.id;

alter table public.campaign_application_notes
  add column history_id bigint references public.campaign_application_status_history(id);
create index noor_notes_history_idx on public.campaign_application_notes(history_id) where history_id is not null;

create unique index noor_one_selected_creator
  on public.campaign_applications (campaign_id, creator_user_id)
  where status in ('approved', 'completed');

create function public.noor_guard_selection_capacity()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.max_creators is not null and new.max_creators is distinct from old.max_creators
    and (select count(*) from public.campaign_applications
      where campaign_id = new.campaign_id and status in ('approved','completed')) > new.max_creators
  then raise sqlstate 'PT409' using message = 'Capacity cannot be below occupied slots'; end if;
  return new;
end
$$;
revoke all on function public.noor_guard_selection_capacity() from public, anon, authenticated;
create trigger noor_selection_capacity before update of max_creators on public.campaign_details
for each row execute function public.noor_guard_selection_capacity();

create or replace function public.noor_application_transition(target uuid, operation text, next_status text, internal_note text)
returns public.campaign_applications language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  admin boolean := public.noor_role() = 'admin';
  application public.campaign_applications;
  capacity integer;
  previous text;
  history bigint;
begin
  if actor is null or (operation is distinct from 'withdraw' and not admin) then raise insufficient_privilege; end if;
  select c.max_creators into capacity from public.campaign_details c join public.campaign_applications a
    on a.campaign_id = c.campaign_id where a.id = target for update of c;
  select * into application from public.campaign_applications where id = target for update;
  if not found or (not admin and application.creator_user_id <> actor) then
    raise sqlstate 'PT404' using message = 'Application not found';
  end if;
  previous := application.status;
  if operation = 'withdraw' then
    next_status := 'withdrawn';
    internal_note := null;
    if previous not in ('pending','under_review','waitlisted') then
      raise sqlstate 'PT409' using message = 'Application can no longer be withdrawn';
    end if;
  elsif operation = 'deselect' then
    if previous <> 'approved' then
      raise sqlstate 'PT409' using message = 'Application is not currently selected';
    end if;
    next_status := 'under_review';
  elsif operation = 'review' then
    if next_status is distinct from previous and next_status is not null and not (
      (previous in ('pending','under_review','waitlisted')
        and next_status in ('under_review','waitlisted','approved','rejected'))
      or (previous = 'approved' and next_status in ('completed','under_review','waitlisted','rejected'))
      or (previous = 'rejected' and next_status = 'under_review')
    ) then raise sqlstate 'PT409' using message = 'Invalid application transition'; end if;
    if next_status = 'approved' and previous <> 'approved' and capacity is not null and (
      select count(*) from public.campaign_applications
      where campaign_id = application.campaign_id and status in ('approved','completed')
    ) >= capacity then raise sqlstate 'PT409' using message = 'Campaign is at capacity'; end if;
  else raise sqlstate 'PT422' using message = 'Unknown application operation';
  end if;

  if next_status is not null and next_status <> previous then
    update public.campaign_applications set status = next_status where id = target returning * into application;
    insert into public.campaign_application_status_history (application_id, previous_status, status, actor_user_id)
    values (target, previous, next_status, actor) returning id into history;
  end if;
  if internal_note is not null then
    insert into public.campaign_application_notes (application_id, author_id, note, history_id)
    values (target, actor, internal_note, history);
  end if;
  return application;
end
$$;

create function public.noor_admin_applications(campaign text, state text, search_term text,
  oldest_first boolean, page_limit integer, page_offset integer)
returns setof jsonb language plpgsql stable security invoker set search_path = '' as $$
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  if page_limit is null or page_limit not between 1 and 100
    or page_offset is null or page_offset not between 0 and 999900
    or length(search_term) > 200 then raise sqlstate 'PT422' using message = 'Invalid list filter'; end if;
  return query
    select to_jsonb(a) || jsonb_build_object('creator', to_jsonb(p))
    from public.campaign_applications a left join public.creator_profiles p on p.user_id = a.creator_user_id
    where (campaign is null or a.campaign_id = campaign)
      and (state is null or a.status = state)
      and (coalesce(search_term, '') = ''
        or strpos(lower(p.full_name), lower(search_term)) > 0
        or strpos(lower(p.email), lower(search_term)) > 0
        or strpos(lower(a.social_account_snapshot->>'username'), nullif(lower(ltrim(search_term, '@')), '')) > 0
        or exists (
          select 1 from public.creator_social_accounts s where s.creator_user_id = a.creator_user_id
            and strpos(s.username, nullif(lower(ltrim(search_term, '@')), '')) > 0
        ))
    order by case when oldest_first then a.submitted_at end asc,
      case when not oldest_first then a.submitted_at end desc, a.id
    limit page_limit offset page_offset;
end
$$;

create function public.noor_campaign_applicant_statistics(campaign text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  capacity integer;
  occupied bigint;
  approved bigint;
  total bigint;
  statuses jsonb;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  select max_creators into capacity from public.campaign_details where campaign_id = campaign;
  if not found then raise sqlstate 'PT404' using message = 'Campaign not found'; end if;
  select count(*), count(*) filter (where status in ('approved','completed')),
    count(*) filter (where status = 'approved')
  into total, occupied, approved from public.campaign_applications where campaign_id = campaign;
  select coalesce(jsonb_object_agg(status, count), '{}'::jsonb) into statuses from (
    select status, count(*) from public.campaign_applications where campaign_id = campaign group by status
  ) counts;
  return jsonb_build_object('total_applications', total, 'approved_count', approved, 'occupied_slots', occupied,
    'max_slots', capacity, 'available_slots', case when capacity is not null then greatest(0, capacity - occupied) end,
    'by_status', statuses);
end
$$;

revoke all on function public.noor_admin_applications(text,text,text,boolean,integer,integer),
  public.noor_campaign_applicant_statistics(text) from public, anon;
grant execute on function public.noor_admin_applications(text,text,text,boolean,integer,integer),
  public.noor_campaign_applicant_statistics(text) to authenticated;

commit;
