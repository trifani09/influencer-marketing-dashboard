begin;

create table public.creator_profiles (
  user_id uuid primary key references auth.users(id),
  full_name text not null check (length(btrim(full_name)) between 1 and 200),
  email text not null check (length(email) <= 320 and email like '%_@_%'),
  whatsapp text,
  location text,
  bio text,
  niche text,
  preferred_platforms text[] not null default '{}',
  rate_card jsonb not null default '{}' check (jsonb_typeof(rate_card) = 'object'),
  portfolio_urls text[] not null default '{}',
  photo_path text,
  verified boolean not null default false
);

create table public.creator_social_accounts (
  id uuid primary key default gen_random_uuid(),
  creator_user_id uuid not null references public.creator_profiles(user_id),
  platform text not null check (platform in ('instagram','tiktok','threads','youtube','facebook','other')),
  username text not null check (username ~ '^[a-z0-9_.-]{1,100}$'),
  profile_url text not null check (profile_url ~ '^https?://'),
  follower_count bigint check (follower_count >= 0),
  engagement_rate numeric(7,4) check (engagement_rate between 0 and 100),
  verified boolean not null default false,
  retired_at timestamptz,
  unique (creator_user_id, platform, username)
);

create table public.campaign_questions (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null references public.campaign_details(campaign_id),
  title text not null check (length(btrim(title)) between 1 and 200),
  description text,
  kind text not null check (kind in ('short_text','long_text','single_choice','multiple_choice','dropdown','number','date','url','file','image')),
  required boolean not null default false,
  options text[] not null default '{}',
  display_order integer not null default 0,
  max_length integer check (max_length between 1 and 10000),
  max_bytes integer check (max_bytes between 1 and 10485760),
  mime_types text[],
  check (kind not in ('single_choice','multiple_choice','dropdown') or cardinality(options) > 0)
);
create index campaign_questions_campaign_idx on public.campaign_questions (campaign_id, display_order);

create table public.campaign_deliverable_options (
  id uuid primary key default gen_random_uuid(),
  campaign_id text not null references public.campaign_details(campaign_id),
  platform text not null check (length(btrim(platform)) between 1 and 60),
  description text not null check (length(btrim(description)) between 1 and 2000),
  quantity integer not null check (quantity > 0),
  creator_fee numeric(16,2) not null check (creator_fee >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  deadline timestamptz not null
);
create index noor_deliverable_campaign_idx on public.campaign_deliverable_options (campaign_id);

alter table public.campaign_applications
  add column social_account_id uuid references public.creator_social_accounts(id),
  add column social_account_snapshot jsonb,
  add column submitted_rate numeric(16,2) check (submitted_rate >= 0),
  add column currency text check (currency ~ '^[A-Z]{3}$');

create table public.campaign_application_answers (
  application_id uuid references public.campaign_applications(id),
  question_id uuid references public.campaign_questions(id),
  answer jsonb not null,
  primary key (application_id, question_id)
);
create table public.campaign_application_choices (
  application_id uuid references public.campaign_applications(id),
  option_id uuid references public.campaign_deliverable_options(id),
  primary key (application_id, option_id)
);
create table public.campaign_application_files (
  application_id uuid references public.campaign_applications(id),
  object_path text,
  primary key (application_id, object_path)
);
create index noor_application_file_path_idx on public.campaign_application_files (object_path);
create table public.creator_portfolio_files (
  user_id uuid references public.creator_profiles(user_id),
  object_path text,
  primary key (user_id, object_path)
);
create table public.campaign_application_notes (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.campaign_applications(id),
  author_id uuid not null references auth.users(id),
  note text not null check (length(btrim(note)) between 1 and 4000),
  created_at timestamptz not null default now()
);

do $$
declare table_name text;
begin
  foreach table_name in array array['creator_profiles','creator_social_accounts','campaign_questions',
    'campaign_deliverable_options','campaign_application_answers','campaign_application_choices',
    'campaign_application_files','creator_portfolio_files','campaign_application_notes']
  loop
    execute format('alter table public.%I enable row level security', table_name);
    execute format('revoke all on public.%I from anon, authenticated', table_name);
    execute format('grant select on public.%I to authenticated', table_name);
  end loop;
end
$$;

create policy noor_profile_read on public.creator_profiles for select to authenticated
  using (user_id = (select auth.uid()) or (select public.noor_role()) = 'admin');
create policy noor_account_read on public.creator_social_accounts for select to authenticated
  using (creator_user_id = (select auth.uid()) or (select public.noor_role()) = 'admin');
create policy noor_questions_read on public.campaign_questions for select to authenticated
  using (exists (select 1 from public.campaign_details c where c.campaign_id = campaign_questions.campaign_id)
    or exists (select 1 from public.campaign_applications a where a.campaign_id = campaign_questions.campaign_id));
create policy noor_options_read on public.campaign_deliverable_options for select to authenticated
  using (exists (select 1 from public.campaign_details c where c.campaign_id = campaign_deliverable_options.campaign_id)
    or exists (select 1 from public.campaign_applications a where a.campaign_id = campaign_deliverable_options.campaign_id));
create policy noor_answers_read on public.campaign_application_answers for select to authenticated
  using (exists (select 1 from public.campaign_applications a where a.id = application_id));
create policy noor_choices_read on public.campaign_application_choices for select to authenticated
  using (exists (select 1 from public.campaign_applications a where a.id = application_id));
create policy noor_application_files_read on public.campaign_application_files for select to authenticated
  using (exists (select 1 from public.campaign_applications a where a.id = application_id));
create policy noor_portfolio_read on public.creator_portfolio_files for select to authenticated
  using (user_id = (select auth.uid()) or (select public.noor_role()) = 'admin');
create policy noor_notes_read on public.campaign_application_notes for select to authenticated
  using ((select public.noor_role()) = 'admin');

commit;
