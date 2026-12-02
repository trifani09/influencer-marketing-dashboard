# Admin application management

Apply `supabase/migrations/20261208_admin_application_management.sql` after the Phase 2 migrations. The migration preserves rejected applications and all existing history. It reconstructs previous statuses from the existing timeline. Historical actors remain null because the earlier schema did not record them. If the database has custom-imported duplicate approved or completed rows for a campaign and creator, reconcile those rows before applying the new uniqueness index.

Send the existing Supabase bearer token on each request. Requests with JSON bodies use `Content-Type: application/json`.

| Method and route under `/api/v1` | Behavior |
| --- | --- |
| GET /admin/applications | Admin list. Filter with `campaign_id`, `status`, or `q`. Sort with `sort=newest\|oldest` and paginate with `page` and `limit`. |
| GET /campaigns/:id/applications | Same admin list scoped to one campaign. |
| GET /applications/:id | Admin or owner. Includes answers, selected SOW and fees, submission rate, attachments, and history. Admin responses include the creator profile, accounts, and private notes. |
| PATCH /applications/:id/status | Admin reviews an application. Use `under_review`, `approved`, `rejected`, `waitlisted`, or an allowed completion transition. Optionally pass `reason` or `note`. |
| POST /applications/:id/approve, /reject, /waitlist | Admin decision shortcuts. Optional JSON `{"reason":"..."}`. |
| POST /applications/:id/notes | Admin adds a private standalone note with `{"note":"..."}`. |
| GET /applications/:id/history | Chronological audit history. Linked reasons are shown to admins through the notes relation. |
| PATCH /applications/:id/selection | Admin selects with `{"selected":true}` or reverses a current approval with `{"selected":false,"reason":"Creator unavailable"}`. Reversal returns the application to `under_review`. |
| GET /campaigns/:id/applicant-statistics | Admin counts by application status and reports current slot occupancy. |

Search matches creator name, email, current social account usernames and the submitted username snapshot. An initial @ is optional for username matching. Read screenshot and supporting file paths from the application detail and download from the private Phase 2 Storage bucket with the authenticated Supabase client.

A selection is an approved application associated with the campaign. Approved and completed applications consume slots. `approved_count` counts current approvals, and `occupied_slots` also includes completed applications. A null campaign limit gives null `available_slots`. The campaign row lock serializes review decisions and capacity changes. A partial unique index prevents selecting the same creator twice. Completed and withdrawn applications are terminal through these endpoints.

For example, the statistics endpoint can return:

```json
{"data":{"total_applications":3,"approved_count":1,"max_slots":2,"occupied_slots":1,"available_slots":1,"by_status":{"approved":1,"pending":1,"waitlisted":1}}}
```

New status events include `previous_status`, `status` (the new status), `actor_user_id`, and `recorded_at`. Reasons are linked private notes. The application and history RLS continue to limit creators to their own records. The existing notes policy keeps notes admin-only, including when PostgREST embeds notes in the history response. List and statistics functions check the database role before querying. Review commands check the admin role inside the database even when called directly through Supabase.

Phase 4 can connect the existing dashboard to these routes and verify the complete admin workflow on staging. A creator-facing request for additional information needs messaging or a notification workflow and is currently unavailable.
