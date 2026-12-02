# Campaign execution API

Apply the migrations in order after Phase 3:

1. `20261209_campaign_execution.sql` adds assignments tied to approved applications, execution deliverables linked to selected SOW options, submission versions and attached files, review records, private assignment notes, and progress views.
2. `20261210_execution_storage.sql` adds a private Supabase Storage bucket for execution assets. Existing Phase 2 bucket policies continue to apply to Phase 2 files.
3. `20261211_execution_commands.sql` adds role-checked transactions for assignment changes, submissions, and review.

Use the existing `SUPABASE_URL` and `SUPABASE_ANON_KEY` server variables and send `Authorization: Bearer <access-token>` on all calls. No additional environment variables are needed.

| Method and path under `/api/v1` | Behavior |
| --- | --- |
| GET /assignments or /campaigns/:id/assignments | List assignments visible to the caller. Filter with `status`. |
| POST /assignments | Admin creates one assignment per creator and campaign. Supply `application_id`, optional `starts_at`, `due_at`, and `admin_note`. |
| GET, PATCH /assignments/:id | Owner or admin reads. Admin updates dates, notes, or lifecycle status. |
| GET /assignments/:id/progress | Counts and next upcoming task deadline. |
| GET, POST /assignments/:id/deliverables | List visible tasks. Admins can add tasks. |
| GET /campaigns/:id/deliverables | List visible tasks for the campaign. |
| GET, PATCH /deliverables/:id | Owner or admin reads. Admin edits tasks that are neither awaiting review nor approved. |
| GET, POST /deliverables/:id/submissions | Read version history or submit content as the owning creator. POST also creates revised versions. |
| GET /submissions | Admin queue for submitted versions on open assignments. |
| GET /submissions/:id or /submissions/:id/reviews | Read submission, files, and review feedback with owner or admin access. |
| POST /submissions/:id/review | Admin approves, requests revision, or rejects the submitted version. |

Lists use `page` and `limit`. Deliverable lists accept `status` and `deadline=upcoming` or `deadline=overdue`. Send ISO 8601 timestamps with an explicit offset. Upcoming means due within the next 168 hours. Overdue means the deadline passed while work is pending, rejected, or needs revision. Approved work, closed assignments, and submissions currently awaiting review are excluded from both deadline filters.

## Requests and responses

Create an assignment with `POST /api/v1/assignments`:

```json
{"application_id":"<approved-application-uuid>","starts_at":"2027-03-01T09:00:00+07:00","admin_note":"Confirm product arrival."}
```

Selected SOW options seed tasks with their original platform, description, quantity, and deadline. The new task retains the SOW option ID. An admin can set its content type, which starts as `unspecified` because Phase 2 options do not define one. To add a task, POST to the assignment's deliverables collection with `title`, `platform`, `content_type`, `due_at`, and optional `instructions` and `quantity`.

Submit to `POST /api/v1/deliverables/<uuid>/submissions`:

```json
{"content_url":"https://example.com/creator-content","caption":"Product introduction","proof_path":"<creator-uuid>/<file-uuid>.png","published_at":"2027-03-02T14:00:00+07:00"}
```

HTTP 201 returns the stored submission, for example `{"data":{"id":"<submission-uuid>","version":1,"status":"submitted"}}` with additional fields. Supply a URL or `content_path`. `scheduled_at`, `published_at`, `notes`, and `proof_path` are optional. Submit the task's full quantity as one version.

Upload files directly with the authenticated Supabase Storage client to `noor-execution-v1` using the creator's UUID as the first path segment and a random UUID filename with an allowed extension. Use `upsert: false`. Attach the returned path in the submission request. JPEG, PNG, WebP, PDF, MP4, and WebM content files can be up to 50 MiB. Proof accepts images and PDF up to 10 MiB. The database validates object ownership, recorded size, and MIME metadata. Byte inspection and malware scanning are outside this phase.

Review through `POST /api/v1/submissions/<uuid>/review`:

```json
{"decision":"revision_requested","feedback":"Add the disclosure to the first frame."}
```

Decisions are `approved`, `revision_requested`, and `rejected`. Revision requires feedback. A rejection permits another version and leaves the original campaign application unchanged. Previous versions and reviews remain readable. When all tasks are approved, the assignment becomes `approved`. An admin then marks it `completed` with `PATCH /assignments/:id` and `{"status":"completed"}`. Admins can also start or cancel assignments. Cancelling blocks further submission and review. A creator whose application selection was reversed cannot submit new work, and pending work cannot be reviewed while that selection is inactive.

## Access and verification

RLS limits assignments to owners and admins. Tasks, versions, files, and reviews inherit that boundary. Assignment notes are admin-only. Review feedback is shared with the creator. Progress views run with the caller's permissions. The execution bucket permits owners to upload to their namespace and admins to download attached files. Browser updates and deletes are blocked to retain evidence. Client writes to workflow tables use guarded RPCs and assignment row locks.

Run the Node suite and the isolated PostgreSQL workflow script described in the creator API guide. Live Supabase Storage transfers and Vercel routing still require staging verification. Upload lifecycle cleanup, reminders, and Phase 5 payments remain outside this phase.
