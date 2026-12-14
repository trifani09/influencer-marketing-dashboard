create table if not exists public.shared_campaign_records (
  id text primary key,
  record jsonb not null check (jsonb_typeof(record) = 'object'),
  updated_at timestamptz not null default now()
);

alter table public.shared_campaign_records enable row level security;

grant select, insert, update on public.shared_campaign_records to authenticated;

drop policy if exists "Authenticated users can read shared campaigns"
  on public.shared_campaign_records;
create policy "Authenticated users can read shared campaigns"
  on public.shared_campaign_records
  for select to authenticated
  using (true);

drop policy if exists "Authenticated users can insert shared campaigns"
  on public.shared_campaign_records;
create policy "Authenticated users can insert shared campaigns"
  on public.shared_campaign_records
  for insert to authenticated
  with check (true);

drop policy if exists "Authenticated users can update shared campaigns"
  on public.shared_campaign_records;
create policy "Authenticated users can update shared campaigns"
  on public.shared_campaign_records
  for update to authenticated
  using (true)
  with check (true);
