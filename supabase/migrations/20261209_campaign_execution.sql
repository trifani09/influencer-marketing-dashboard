begin;

create table public.campaign_assignments (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null unique references public.campaign_applications(id),
  campaign_id text not null references public.campaign_details(campaign_id),
  creator_user_id uuid not null references auth.users(id),
  status text not null default 'not_started' check (status in
    ('not_started','in_progress','content_submitted','revision_requested','approved','completed','cancelled')),
  assigned_at timestamptz not null default now(),
  starts_at timestamptz,
  due_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, creator_user_id),
  check (starts_at <= due_at)
);
create index noor_assignment_owner on public.campaign_assignments(creator_user_id);

create table public.campaign_assignment_notes (
  assignment_id uuid primary key references public.campaign_assignments(id),
  note text not null check (length(btrim(note)) between 1 and 4000),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);

create table public.campaign_execution_deliverables (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.campaign_assignments(id),
  sow_option_id uuid references public.campaign_deliverable_options(id),
  title text not null check (length(btrim(title)) between 1 and 200),
  instructions text,
  platform text not null check (length(btrim(platform)) between 1 and 60),
  content_type text not null check (length(btrim(content_type)) between 1 and 100),
  quantity integer not null check (quantity > 0),
  due_at timestamptz not null,
  status text not null default 'pending' check (status in
    ('pending','submitted','revision_requested','approved','rejected')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (assignment_id, sow_option_id)
);
create index noor_execution_deadlines on public.campaign_execution_deliverables(due_at)
  where status in ('pending','revision_requested','rejected');

create table public.campaign_content_submissions (
  id uuid primary key default gen_random_uuid(),
  deliverable_id uuid not null references public.campaign_execution_deliverables(id),
  creator_user_id uuid not null references auth.users(id),
  version integer not null check (version > 0),
  platform text not null,
  content_url text check (content_url ~ '^https?://[^[:space:]]+$' and length(content_url) <= 2048),
  caption text check (length(caption) <= 10000),
  scheduled_at timestamptz,
  published_at timestamptz,
  notes text check (length(notes) <= 4000),
  status text not null default 'submitted' check (status in ('submitted','approved','revision_requested','rejected')),
  submitted_at timestamptz not null default now(),
  unique (deliverable_id, version)
);
create index noor_submissions_review_queue on public.campaign_content_submissions(submitted_at, id)
  where status = 'submitted';

create table public.campaign_submission_files (
  submission_id uuid references public.campaign_content_submissions(id),
  kind text check (kind in ('content','proof')),
  object_path text not null,
  primary key (submission_id, kind)
);
create index noor_submission_file_object on public.campaign_submission_files(object_path);

create table public.campaign_submission_reviews (
  id uuid primary key default gen_random_uuid(),
  submission_id uuid not null unique references public.campaign_content_submissions(id),
  admin_user_id uuid not null references auth.users(id),
  decision text not null check (decision in ('approved','revision_requested','rejected')),
  feedback text check (length(feedback) <= 4000),
  reviewed_at timestamptz not null default now(),
  check (decision <> 'revision_requested' or coalesce(length(btrim(feedback)), 0) > 0)
);

do $$
declare relation text;
begin
  foreach relation in array array['campaign_assignments','campaign_assignment_notes',
    'campaign_execution_deliverables','campaign_content_submissions','campaign_submission_files','campaign_submission_reviews']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from anon, authenticated', relation);
    execute format('grant select on public.%I to authenticated', relation);
  end loop;
end
$$;

create policy noor_assignment_read on public.campaign_assignments for select to authenticated
  using (creator_user_id = (select auth.uid()) or (select public.noor_role()) = 'admin');
create policy noor_assignment_notes_read on public.campaign_assignment_notes for select to authenticated
  using ((select public.noor_role()) = 'admin');
create policy noor_execution_deliverable_read on public.campaign_execution_deliverables for select to authenticated
  using (exists (select 1 from public.campaign_assignments a where a.id = assignment_id));
create policy noor_execution_submission_read on public.campaign_content_submissions for select to authenticated
  using (exists (select 1 from public.campaign_execution_deliverables d where d.id = deliverable_id));
create policy noor_execution_files_read on public.campaign_submission_files for select to authenticated
  using (exists (select 1 from public.campaign_content_submissions s where s.id = submission_id));
create policy noor_execution_reviews_read on public.campaign_submission_reviews for select to authenticated
  using (exists (select 1 from public.campaign_content_submissions s where s.id = submission_id));

create view public.campaign_deliverable_progress with (security_invoker = true) as
select d.*, a.campaign_id, a.creator_user_id,
  (a.status not in ('cancelled','completed') and d.status in ('pending','revision_requested','rejected')
    and d.due_at < now()) as overdue,
  (a.status not in ('cancelled','completed') and d.status in ('pending','revision_requested','rejected')
    and d.due_at between now() and now() + interval '168 hours') as upcoming
from public.campaign_execution_deliverables d join public.campaign_assignments a on a.id = d.assignment_id;
revoke all on public.campaign_deliverable_progress from anon, authenticated;
grant select on public.campaign_deliverable_progress to authenticated;

create view public.campaign_assignment_progress with (security_invoker = true) as
select a.id as assignment_id, a.campaign_id, a.status, a.completed_at,
  count(d.id) as total_deliverables,
  count(d.id) filter (where d.status = 'approved') as approved,
  count(d.id) filter (where d.status = 'submitted' and a.status <> 'cancelled') as awaiting_review,
  count(d.id) filter (where d.status = 'revision_requested' and a.status <> 'cancelled') as revisions,
  count(d.id) filter (where d.overdue) as overdue,
  count(d.id) filter (where d.upcoming) as upcoming,
  min(d.due_at) filter (where d.upcoming) as next_due_at
from public.campaign_assignments a left join public.campaign_deliverable_progress d on d.assignment_id = a.id
group by a.id;
revoke all on public.campaign_assignment_progress from anon, authenticated;
grant select on public.campaign_assignment_progress to authenticated;

commit;
