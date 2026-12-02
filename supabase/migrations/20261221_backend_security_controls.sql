begin;

create table public.api_rate_windows (
  user_id uuid not null references auth.users(id) on delete cascade,
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null check(hits>0),
  primary key(user_id,bucket)
);
alter table public.api_rate_windows enable row level security;
revoke all on public.api_rate_windows from anon,authenticated;

create function public.noor_api_rate_limit(bucket_name text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  cap integer;
  counter integer;
  minute_start timestamptz := date_trunc('minute',clock_timestamp());
begin
  if actor is null then raise insufficient_privilege; end if;
  cap := case bucket_name when 'write' then 60 when 'report' then 20 when 'profile' then 30 end;
  if cap is null then raise sqlstate 'PT422'; end if;
  insert into public.api_rate_windows as w(user_id,bucket,window_start,hits)
    values(actor,bucket_name,minute_start,1)
    on conflict(user_id,bucket) do update set
      hits=case when w.window_start<minute_start then 1 else least(w.hits+1,cap+1) end,
      window_start=greatest(w.window_start,minute_start)
    returning hits into counter;
  return counter<=cap;
end
$$;
revoke all on function public.noor_api_rate_limit(text) from public,anon;
grant execute on function public.noor_api_rate_limit(text) to authenticated;

create table public.oauth_consumed_states (
  state_digest text primary key check(state_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null
);
create index noor_oauth_state_expiry on public.oauth_consumed_states(expires_at);
alter table public.oauth_consumed_states enable row level security;
revoke all on public.oauth_consumed_states from anon,authenticated;

create table public.oauth_replay_configuration (
  singleton boolean primary key default true check(singleton),
  claim_secret_hash text not null check(claim_secret_hash ~ '^[0-9a-f]{64}$')
);
alter table public.oauth_replay_configuration enable row level security;
revoke all on public.oauth_replay_configuration from anon,authenticated;

create function public.noor_claim_oauth_state(digest text, claim_secret text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(length(claim_secret),0) not between 32 and 256 or not exists (
    select 1 from public.oauth_replay_configuration
    where claim_secret_hash=encode(sha256(convert_to(claim_secret,'UTF8')),'hex')
  ) then raise insufficient_privilege; end if;
  if digest is null or digest !~ '^[0-9a-f]{64}$' then return false; end if;
  delete from public.oauth_consumed_states where state_digest in (
    select state_digest from public.oauth_consumed_states where expires_at<now() order by expires_at limit 100
  );
  insert into public.oauth_consumed_states(state_digest,expires_at)
    values(digest,now()+interval '11 minutes') on conflict do nothing;
  return found;
end
$$;
revoke all on function public.noor_claim_oauth_state(text,text) from public,authenticated;
grant execute on function public.noor_claim_oauth_state(text,text) to anon;
commit;
