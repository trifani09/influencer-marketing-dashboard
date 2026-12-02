begin;

create table public.notification_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  categories jsonb not null default '{}',
  in_app boolean not null default true,
  updated_at timestamptz not null default now(),
  check (jsonb_typeof(categories) = 'object')
);

create table public.notification_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_type text not null,
  category text not null check (category in ('campaign','application','assignment','deliverable','financial','system')),
  entity_type text not null,
  entity_id text not null,
  campaign_id text references public.campaign_details(campaign_id),
  recipient_user_id uuid references auth.users(id) on delete set null,
  audience text not null check (audience in ('direct','admins','creators','participants')),
  essential boolean not null default false,
  state text not null default 'pending' check (state in ('pending','delivered','failed')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  last_error text
);
create index noor_notification_event_queue on public.notification_events(state,created_at,id);

create table public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.notification_events(id),
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  title text not null,
  message text not null,
  entity_type text not null,
  entity_id text not null,
  destination text,
  metadata jsonb not null default '{}',
  read_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id,recipient_user_id)
);
create index noor_notifications_inbox on public.user_notifications(recipient_user_id,created_at desc,id)
  where archived_at is null;
create index noor_notifications_unread on public.user_notifications(recipient_user_id)
  where read_at is null and archived_at is null;
create index noor_notifications_type on public.user_notifications(recipient_user_id,type,created_at desc);

create table public.platform_activity (
  id bigint generated always as identity primary key,
  actor_user_id uuid,
  actor_role text,
  action text not null,
  entity_type text not null,
  entity_id text not null,
  campaign_id text references public.campaign_details(campaign_id),
  description text not null,
  previous_values jsonb,
  new_values jsonb,
  ip_address inet,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index noor_platform_activity_recent on public.platform_activity(created_at desc,id desc);
create index noor_platform_activity_campaign on public.platform_activity(campaign_id,created_at desc,id desc);

do $$
declare relation text;
begin
  foreach relation in array array['notification_preferences','notification_events','user_notifications','platform_activity'] loop
    execute format('alter table public.%I enable row level security',relation);
    execute format('revoke all on public.%I from anon,authenticated',relation);
    execute format('grant select on public.%I to authenticated',relation);
  end loop;
end
$$;
create policy noor_own_notification_preferences on public.notification_preferences for select to authenticated
  using (user_id=(select auth.uid()));
create policy noor_own_notifications on public.user_notifications for select to authenticated
  using (recipient_user_id=(select auth.uid()));
create policy noor_admin_notification_events on public.notification_events for select to authenticated
  using ((select public.noor_role())='admin');
create policy noor_admin_platform_activity on public.platform_activity for select to authenticated
  using ((select public.noor_role())='admin');

create function public.noor_enqueue_notification(event_key text,event_type text,category text,
  entity_type text,entity_id text,campaign_id text,recipient uuid,audience text,essential boolean default false)
returns void language sql security definer set search_path = '' as $$
  insert into public.notification_events(event_key,event_type,category,entity_type,entity_id,campaign_id,recipient_user_id,audience,essential)
  values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (event_key) do nothing
$$;
revoke all on function public.noor_enqueue_notification(text,text,text,text,text,text,uuid,text,boolean) from public,anon,authenticated;

create function public.noor_notification_inbox(action text,target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  affected bigint;
begin
  if actor is null then raise insufficient_privilege; end if;
  if action='count' then
    select count(*) into affected from public.user_notifications
      where recipient_user_id=actor and archived_at is null and read_at is null;
    return jsonb_build_object('unread',affected);
  elsif action in ('read','read_all','archive') then
    update public.user_notifications set
      read_at=case when action='archive' then read_at else coalesce(read_at,now()) end,
      archived_at=case when action='archive' then now() else archived_at end
    where recipient_user_id=actor and archived_at is null
      and ((action='read_all' and read_at is null) or id=target);
    get diagnostics affected=row_count;
    if action <> 'read_all' and affected=0 then
      if action='archive' and exists(select 1 from public.user_notifications where id=target and recipient_user_id=actor)
        then return jsonb_build_object('affected',0); end if;
      raise sqlstate 'PT404' using message = 'Notification not found';
    end if;
    return jsonb_build_object('affected',affected);
  end if;
  raise sqlstate 'PT422' using message = 'Invalid inbox operation';
end
$$;

create function public.noor_save_notification_preferences(changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  categories jsonb := coalesce(changes->'categories','{}'::jsonb);
  channel jsonb := changes->'in_app';
  stored public.notification_preferences;
begin
  if actor is null then raise insufficient_privilege; end if;
  if jsonb_typeof(changes) is distinct from 'object' or jsonb_typeof(categories)<>'object'
    or (channel is not null and jsonb_typeof(channel)<>'boolean')
    or (changes - array['categories','in_app']) <> '{}'::jsonb then
    raise sqlstate 'PT422' using message = 'Invalid notification preferences';
  end if;
  if exists(select 1 from jsonb_each(categories) e where e.key not in
    ('campaign','application','assignment','deliverable','financial','system') or jsonb_typeof(e.value)<>'boolean')
    then raise sqlstate 'PT422' using message = 'Invalid notification category'; end if;
  insert into public.notification_preferences as p(user_id,categories,in_app)
    values(actor,categories,coalesce(channel::boolean,true))
    on conflict(user_id) do update set categories=p.categories||excluded.categories,
      in_app=coalesce(channel::boolean,p.in_app), updated_at=now()
    returning * into stored;
  return to_jsonb(stored)-'user_id';
end
$$;
revoke all on function public.noor_notification_inbox(text,uuid),public.noor_save_notification_preferences(jsonb) from public,anon;
grant execute on function public.noor_notification_inbox(text,uuid),public.noor_save_notification_preferences(jsonb) to authenticated;

commit;
