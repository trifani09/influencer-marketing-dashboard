begin;

create function public.noor_queue_due_notifications()
returns void language sql security definer set search_path = '' as $$
  insert into public.notification_events(event_key,event_type,category,entity_type,entity_id,campaign_id,
    recipient_user_id,audience)
  select concat(case when registration_deadline<=now() then 'closed:' else 'open:' end,
      c.campaign_id,':',extract(epoch from registration_start),':',extract(epoch from registration_deadline)),
    case when registration_deadline<=now() then 'campaign_registration_closed' else 'campaign_registration_opened' end,
    'campaign','campaign',c.campaign_id,c.campaign_id,null,
    case when registration_deadline<=now() then 'participants' else 'creators' end
  from public.campaign_details c where c.archived_at is null and c.status='registration_open'
    and c.registration_start<=now()
  on conflict(event_key) do nothing;

  insert into public.notification_events(event_key,event_type,category,entity_type,entity_id,campaign_id,
    recipient_user_id,audience)
  select concat('deadline:',d.id,':',extract(epoch from d.due_at),':',d.overdue),
    case when d.overdue then 'deliverable_overdue' else 'deliverable_deadline_approaching' end,
    'deliverable','deliverable',d.id::text,d.campaign_id,d.creator_user_id,'direct'
  from public.campaign_deliverable_progress d
  join public.campaign_assignments a on a.id=d.assignment_id
  join public.campaign_applications x on x.id=a.application_id
  where (d.overdue or d.due_at between now() and now()+interval '24 hours')
    and d.status in ('pending','revision_requested','rejected')
    and a.status not in ('cancelled','completed') and x.status in ('approved','completed')
  on conflict(event_key) do nothing
$$;
revoke all on function public.noor_queue_due_notifications() from public,anon,authenticated;

create function public.noor_process_notification_events(batch_size integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job public.notification_events;
  delivered integer := 0;
  failed integer := 0;
begin
  if batch_size is null or batch_size not between 1 and 500 then raise sqlstate 'PT422'; end if;
  perform public.noor_queue_due_notifications();
  for job in select * from public.notification_events where state='pending'
    order by created_at,id limit batch_size for update skip locked
  loop
    begin
      with audience as (
        select job.recipient_user_id as id where job.audience='direct'
        union
        select r.user_id from public.user_roles r where job.audience in ('admins','participants') and r.role='admin'
        union
        select p.user_id from public.creator_profiles p left join public.user_roles r on r.user_id=p.user_id
          where job.audience='creators' and coalesce(r.role,'creator')='creator'
        union
        select x.creator_user_id from public.campaign_applications x
          where job.audience='participants' and x.campaign_id=job.campaign_id
            and x.status not in ('rejected','withdrawn')
      )
      insert into public.user_notifications(event_id,recipient_user_id,type,title,message,entity_type,entity_id,metadata)
      select job.id,u.id,job.event_type,initcap(replace(job.event_type,'_',' ')),
        case job.category
          when 'financial' then 'Open your financial records for details.'
          when 'application' then 'Open the related application for details.'
          when 'deliverable' then 'Open the related deliverable or submission for details.'
          else 'Open the related record for details.' end,
        job.entity_type,job.entity_id,jsonb_build_object('category',job.category,'campaign_id',job.campaign_id)
      from audience a join auth.users u on u.id=a.id
      left join public.notification_preferences p on p.user_id=u.id
      where (job.essential or (coalesce(p.in_app,true) and coalesce((p.categories->>job.category)::boolean,true)))
        and (job.event_type not in ('deliverable_overdue','deliverable_deadline_approaching') or exists (
          select 1 from public.campaign_deliverable_progress d
          join public.campaign_assignments a on a.id=d.assignment_id
          join public.campaign_applications x on x.id=a.application_id
          where d.id::text=job.entity_id and d.creator_user_id=u.id
            and job.event_key=concat('deadline:',d.id,':',extract(epoch from d.due_at),':',d.overdue)
            and d.status in ('pending','revision_requested','rejected')
            and a.status not in ('cancelled','completed') and x.status in ('approved','completed')
        ))
        and (job.category<>'financial' or (
          job.entity_type='creator_fee' and exists (
            select 1 from public.campaign_creator_fees f where f.id::text=job.entity_id and f.creator_user_id=u.id and f.status='approved'
          ) or job.entity_type='payment' and exists (
            select 1 from public.campaign_creator_payments pay join public.campaign_creator_fees f on f.id=pay.fee_id
            where pay.id::text=job.entity_id and f.creator_user_id=u.id and f.status='approved'
          )
        ))
      on conflict(event_id,recipient_user_id) do nothing;
      update public.notification_events set state='delivered',attempts=attempts+1,
        processed_at=now(),last_error=null where id=job.id;
      delivered:=delivered+1;
    exception when others then
      update public.notification_events set state='failed',attempts=attempts+1,
        processed_at=now(),last_error=sqlstate where id=job.id;
      failed:=failed+1;
    end;
  end loop;
  return jsonb_build_object('delivered_events',delivered,'failed_events',failed);
end
$$;
revoke all on function public.noor_process_notification_events(integer) from public,anon,authenticated;

create function public.noor_admin_notification_delivery(operation text,target uuid,batch_size integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  if operation='retry' then
    update public.notification_events set state='pending' where id=target and state='failed';
    if not found then raise sqlstate 'PT404' using message = 'Failed event not found'; end if;
    return jsonb_build_object('event_id',target,'state','pending');
  elsif operation='process' then
    return public.noor_process_notification_events(coalesce(batch_size,100));
  end if;
  raise sqlstate 'PT422' using message = 'Invalid delivery operation';
end
$$;
revoke all on function public.noor_admin_notification_delivery(text,uuid,integer) from public,anon;
grant execute on function public.noor_admin_notification_delivery(text,uuid,integer) to authenticated;
commit;
