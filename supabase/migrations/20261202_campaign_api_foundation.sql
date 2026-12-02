begin;

create table public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'creator'))
);
alter table public.user_roles enable row level security;
revoke all on public.user_roles from anon, authenticated;

-- A signed-in user is a creator unless assigned an elevated role by an operator.
create function public.noor_role() returns text
language sql stable security definer set search_path = ''
as $$
  select case when auth.uid() is null then null else
    coalesce((select role from public.user_roles where user_id = auth.uid()), 'creator')
  end
$$;
revoke all on function public.noor_role() from public;
grant execute on function public.noor_role() to authenticated;

create table public.campaign_details (
  campaign_id text primary key references public.shared_campaign_records(id),
  name text not null check (length(btrim(name)) between 1 and 200),
  brand text not null check (length(btrim(brand)) between 1 and 200),
  objective text not null check (length(btrim(objective)) between 1 and 200),
  description text,
  category text,
  cover_url text check (cover_url ~ '^https?://' and length(cover_url) <= 2048),
  brief text,
  terms text,
  budget numeric(16,2) check (budget >= 0),
  currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  registration_start timestamptz,
  registration_deadline timestamptz,
  starts_at timestamptz,
  ends_at timestamptz,
  max_creators integer check (max_creators > 0),
  platforms text[] not null default '{}',
  requirements jsonb not null default '{}' check (jsonb_typeof(requirements) = 'object'),
  status text not null default 'draft' check (status in (
    'draft', 'registration_open', 'registration_closed', 'in_progress', 'completed', 'cancelled'
  )),
  archived_at timestamptz,
  updated_at timestamptz not null default now(),
  check (registration_start < registration_deadline),
  check (starts_at < ends_at),
  check (registration_deadline <= starts_at),
  check (status <> 'registration_open' or (registration_start is not null and registration_deadline is not null))
);
create index campaign_details_discovery_idx on public.campaign_details
  (status, registration_deadline, campaign_id) where archived_at is null;
alter table public.campaign_details enable row level security;
revoke all on public.campaign_details from anon, authenticated;
grant select on public.campaign_details to anon, authenticated;
create policy noor_open_campaigns on public.campaign_details for select to anon, authenticated
  using (archived_at is null and status = 'registration_open'
    and registration_start <= now() and registration_deadline > now());
create policy noor_admin_campaigns on public.campaign_details for select to authenticated
  using ((select public.noor_role()) = 'admin');

-- All management writes use this RPC so direct REST callers enforce the same rules.
create function public.noor_write_campaign(target_id text, action text, payload jsonb)
returns public.campaign_details
language plpgsql security definer set search_path = ''
as $$
declare
  existing public.campaign_details;
  next_row public.campaign_details;
begin
  if public.noor_role() is distinct from 'admin' then
    raise insufficient_privilege using message = 'Admin access required';
  end if;

  if action = 'create' then
    target_id := gen_random_uuid()::text;
    insert into public.shared_campaign_records(id, record) values (
      target_id, jsonb_build_object(
        'name', payload->>'name', 'brand', payload->>'brand', 'goal', payload->>'objective',
        'budget', null, 'spent', 0, 'start', '', 'end', '', 'status', 'Draft', 'color', '#d7e8e5'
      )
    );
    insert into public.campaign_details(campaign_id, name, brand, objective)
      values (target_id, payload->>'name', payload->>'brand', payload->>'objective');
  end if;

  select * into existing from public.campaign_details where campaign_id = target_id for update;
  if not found or existing.archived_at is not null then
    raise sqlstate 'PT404' using message = 'Campaign not found';
  end if;

  if action in ('create', 'update') then
    next_row := jsonb_populate_record(existing, payload - array['campaign_id', 'status', 'archived_at', 'updated_at']);
  else
    next_row := existing;
    case action
      when 'publish' then
        if existing.status not in ('draft', 'registration_closed')
          or existing.registration_deadline is null or existing.registration_deadline <= now() then
          raise sqlstate 'PT409' using message = 'Campaign cannot open registration';
        end if;
        next_row.status := 'registration_open';
      when 'pause', 'close' then
        if existing.status <> 'registration_open' then
          raise sqlstate 'PT409' using message = 'Registration is not open';
        end if;
        next_row.status := 'registration_closed';
      when 'start' then
        if existing.status <> 'registration_closed' then
          raise sqlstate 'PT409' using message = 'Close registration before starting';
        end if;
        next_row.status := 'in_progress';
      when 'complete' then
        if existing.status <> 'in_progress' then
          raise sqlstate 'PT409' using message = 'Campaign is not in progress';
        end if;
        next_row.status := 'completed';
      when 'cancel' then
        if existing.status in ('completed', 'cancelled') then
          raise sqlstate 'PT409' using message = 'Campaign has already ended';
        end if;
        next_row.status := 'cancelled';
      when 'archive' then next_row.archived_at := now();
      else raise sqlstate 'PT422' using message = 'Unknown campaign action';
    end case;
  end if;

  update public.campaign_details set
    name = next_row.name, brand = next_row.brand, objective = next_row.objective,
    description = next_row.description, category = next_row.category, cover_url = next_row.cover_url,
    brief = next_row.brief, terms = next_row.terms, budget = next_row.budget, currency = next_row.currency,
    registration_start = next_row.registration_start, registration_deadline = next_row.registration_deadline,
    starts_at = next_row.starts_at, ends_at = next_row.ends_at, max_creators = next_row.max_creators,
    platforms = next_row.platforms, requirements = next_row.requirements, status = next_row.status,
    archived_at = next_row.archived_at, updated_at = now()
    where campaign_id = target_id returning * into next_row;
  return next_row;
end
$$;
revoke all on function public.noor_write_campaign(text, text, jsonb) from public;
grant execute on function public.noor_write_campaign(text, text, jsonb) to authenticated;

commit;
