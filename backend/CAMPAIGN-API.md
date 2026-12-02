# Campaign API phase 1

The Vercel function at `api/v1/[...route].js` uses the existing Supabase Auth verifier and forwards the caller's bearer token to PostgreSQL through Supabase REST. It uses the existing server environment variables `SUPABASE_URL` and `SUPABASE_ANON_KEY`.

## Database rollout

1. Confirm the live schema and review Storage buckets and policies in Supabase. The repository has no checked-in Storage configuration.
2. Review and apply `supabase/migrations/20261202_campaign_api_foundation.sql` followed by `supabase/migrations/20261203_campaign_reporting_and_applications.sql` to a staging project with the legacy tables. The first creates role lookup, campaign data, and the admin write RPC. The second backfills campaign detail rows, prepares application and status history tables, and adds settled expenses and an admin reporting RPC.
3. Assign each existing dashboard operator an admin role using the SQL editor. Substitute the verified Supabase Auth user UUID.

   ```sql
   insert into public.user_roles (user_id, role)
   values ('<verified-auth-user-uuid>', 'admin')
   on conflict (user_id) do update set role = excluded.role;
   ```

4. Verify the operator's token with `GET /api/v1/auth/me`. Test Vercel routing on a preview deployment with the new routes and the existing profile lookup/OAuth routes.
5. Apply `supabase/cutover/admin_only_shared_records.sql` once dashboard operators are assigned. Until this step, existing direct database access rules are still in effect. Signed-in creators lose access to both legacy shared tables at cutover. Verify this with a creator test account and an admin test account.

The new API uses `campaign_details` with the legacy text ID as its foreign key. Creating a campaign also inserts a legacy draft row in the same transaction. The backfill copies existing names, brands, objectives, USD budgets and recognized statuses. Legacy display dates and spending stay in the original JSONB. Planned or unrecognized statuses import as drafts. The current dashboard still reads and writes legacy JSONB. Subsequent edits and lifecycle changes across the two interfaces are independent. Use the versioned API for the new campaign workflow.

Application tables are read-only for API users in Phase 1. Creators can read only their own applications and associated status history. Admins can read all applications and history. There are no application workflow endpoints in this phase.

## Endpoints

| Method and path under `/api/v1` | Access | Purpose |
| --- | --- | --- |
| GET /auth/me | Signed-in user | Verify token and return the server-resolved role |
| GET /campaigns | Public or admin | Page of open campaigns, or all unarchived campaigns for admins |
| GET /campaigns/:id | Public or admin | Fetch one visible campaign |
| POST /campaigns | Admin | Create a draft |
| PATCH /campaigns/:id | Admin | Update fields |
| DELETE /campaigns/:id | Admin | Archive |
| POST /campaigns/:id/:action | Admin | publish, pause, close, start, complete, cancel, archive |
| GET /dashboard/summary | Admin | Unarchived campaign counts and settled spending by currency |

Use `Authorization: Bearer <Supabase access token>` for authenticated calls. Send JSON with `name`, `brand` and `objective` when creating. Dates use ISO 8601 with an explicit offset. Publishing requires a valid registration window. Pause and close both stop registration. The list accepts `page` and `limit` (maximum 100). Success uses `data` with optional pagination `meta`. Errors use `error.code` and `error.message`.

For later React integration use the same-origin versioned endpoints and the existing Supabase session token. The current local Vite proxy points at the legacy service on port 3001. Test the versioned routes through a Vercel preview or Vercel's local runtime.

## Request examples

```http
POST /api/v1/campaigns
Authorization: Bearer <admin-access-token>
Content-Type: application/json

{"name":"Creator launch","brand":"Noor Creative","objective":"Product launch","budget":"2000.00","currency":"USD"}
```

The response is HTTP 201 with `data` containing the campaign, including its generated `campaign_id` and `status: "draft"`. Set the registration dates before calling `POST /campaigns/:id/publish`.

```http
GET /api/v1/dashboard/summary
Authorization: Bearer <admin-access-token>
```

```json
{"data":{"total_campaigns":1,"registration_open":0,"in_progress":0,"completed":0,"budget_by_currency":[{"currency":"USD","total_budget":"2000.00","spent":"0","utilized_percent":0.00}]}}
```

The dashboard counts registration as open only during its configured window. Spending is the sum of settled, payment-referenced expenses for unarchived campaigns in each expense currency. Trusted operators can record those expenses using the SQL editor during Phase 1. No currency conversion is performed. The percentage is null when the currency has no positive budget.

## Remaining phases

Phase 2 covers creator profiles and social accounts, application submission and resubmission rules, dynamic questions and answers, SOW, and assessment of Storage for supporting files. Review decisions, deliverable submissions, operational expenses, and notifications follow in later phases.
