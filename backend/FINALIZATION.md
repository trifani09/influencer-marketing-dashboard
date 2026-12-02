# Backend finalization and staging handoff

## Architecture verified in the repository

Vercel routes the legacy API and OAuth callbacks to `backend/vercel-handler.js`. The versioned function is `api/v1/[...route].js`, with a fallback through the common catch-all. The local Node entry point now dispatches both generations through the existing Vite proxy. Vercel builds the frontend from the repository root using its existing `vercel.json`. The checked-in frontend manifest specifies React 18.3, Vite 5 and TypeScript. The brief says React 19. This backend phase leaves that dependency and the frontend UI in place.

The frontend uses Supabase Auth. Both API generations verify bearer tokens with Supabase Auth before protected operations. Versioned database calls forward the same token with the public project key. PostgreSQL derives ownership from `auth.uid()`, enforces RLS for reads, and checks the admin role inside privileged workflow functions. Operator-only role assignments are stored in `user_roles`. No browser service-role key is required.

Campaigns retain a foreign key to the legacy campaign ID. Creator profiles belong to Auth users, with separate social accounts. Applications link campaigns, owners, questions, answers, selected SOW, status history, and private review notes. Assignments have one application and per-assignment tasks. Submissions are versioned and retain evidence and reviews. Finance uses approved fees, recorded expenses and payments, and decimal amounts. Its audit log stores previous and new values. The notification outbox and operational activity log are separate. Analytics reads these records through invoker views or authorized projections.

## Module verification

“Completed and verified” below refers to the local tests. Hosted checks are tracked separately.

| Module | Classification and evidence |
| --- | --- |
| Auth, roles, and versioned routing | Completed and verified locally. Invalid sessions, role escalation by direct SQL, and the rate limit were exercised. Hosted JWT and routing checks require staging. |
| Campaigns, creators, applications, forms and SOW | Completed and verified locally. The SQL suite exercises draft and publication, creator profile and account ownership, nine answer types, application submission, and duplicate rejection. |
| Admin selection and audit history | Completed and verified locally. Includes waitlist, rejection, approval, capacity, reversal, and internal-note privacy. Additional-information messaging is partially implemented at the workflow level through private notes only and has no creator-facing request flow. |
| Execution, deliverables, and reviews | Completed and verified locally. Assignment uniqueness, private proof, revisions, owner access, and completion are covered. Live upload and download are blocked by missing staging setup. |
| Budgets, fees, expenses, and payments | Completed and verified locally. Partial payments, reservations, overpayment prevention, currency separation, cancellation, and audit access are covered. External payment gateways and refunds are outside scope. |
| Notifications and activity | Implemented but not fully tested on hosted infrastructure. Local tests cover event rollback, delivery, preferences, retry and deduplication. Enable hosted Cron separately for automatic delivery. |
| Analytics and exports | Completed and verified locally against a 5,000-row cohort. The CSV and Excel-compatible XML serializers and access controls were tested. Performance measurements and campaign views are not implemented. Hosted query plans and opening an exported workbook in desktop Excel were not tested. |
| TikTok and Instagram OAuth and profile lookup | Implemented but not fully tested on hosted infrastructure. Mocked HTTP tests cover configuration, consent, signed state, tampering, replay, and provider mappings. Live provider permissions and callback URLs are blocked by missing credentials and staging configuration. |

## RLS and security audit

| Area | Result |
| --- | --- |
| Legacy JSONB tables | Repository migrations originally grant all signed-in users read and write access. The guarded [legacy cutover](../supabase/cutover/admin_only_shared_records.sql) restricts these tables to admins. The clean-database workflow exercised it. Confirm its actual staging policy before enabling public creator registration. |
| Campaign discovery | RLS limits public reads to non-archived campaigns within their registration window. Admin mutation uses guarded RPCs. Review the fields exposed by the existing public campaign contract, including budget and requirements, before public launch. |
| Private creator data | Cross-user access is denied for applications, execution records, inbox and preferences. Notes, raw financial tables and activity remain admin-only. The private finance projection excludes notes and evidence paths. |
| Inputs and errors | IDs are parameterized or encoded as PostgREST equality filters. RPC JSON is sent in the body. Database messages are mapped to public error envelopes. Versioned server errors log a generated request ID and status without bodies, tokens, query strings, personal identifiers, or stack traces. Legacy integrations retain their existing error envelopes. |
| CORS and OAuth | Versioned preflight is limited to the configured exact origin. OAuth initiation checks HTTPS in production, the registered callback path, and `API_ORIGIN` when set. Popup HTML uses a nonce-based script policy and suppresses referrers. Configuring the replay secret enables a database claim before provider exchange and rejects reuse across instances. |
| Rate limits | With `API_RATE_LIMIT_ENABLED=true`, the database enforces per-minute authenticated limits of 60 versioned writes, 20 dashboard/report reads and 30 profile imports. The database accounts for requests across Vercel instances. Configure Vercel edge rate limiting for anonymous traffic, Auth verification floods and OAuth callbacks. The authenticated API limiter does not replace provider or direct PostgREST limits. |
| Storage | Private bucket policies constrain ownership and access to linked evidence. File validation checks recorded size and MIME metadata. Byte-level content validation, malware scanning, and orphan cleanup remain outstanding. Treat downloaded evidence as untrusted. Verify that staging's actual policies and bucket limits match the migrations. |
| Integrity | The clean SQL chain now tolerates the absence of the legacy example creator. Existing workflow uniqueness, foreign keys, RLS and locks are exercised by the integration suite. Production duplicates, orphaned rows, and policies cannot be evaluated from source alone. |

## API contract and endpoint inventory

Versioned routes use `/api/v1`. Send `Authorization: Bearer <Supabase access token>` and `Content-Type: application/json` for JSON writes. Responses use `{"data": ...}` with optional `meta`. Errors use `{"error":{"code":"HTTP_422","message":"Invalid request data."}}` or a stable Auth/provider code. Versioned responses carry `X-Request-Id`. Typical failure statuses are 400 or 422 for validation, 401 for invalid sessions, 403 for forbidden actions, 404 for missing or inaccessible records, 409 for conflicts, 413 for oversized bodies, 429 for rate limits, and 502 or 503 for upstream failures. Versioned JSON writes are capped at 32 KiB. Lists generally use `page` and `limit` with a maximum of 100. Sort and filter parameters are documented per group.

| API group | Methods, routes, inputs, and examples |
| --- | --- |
| Supabase identity and campaign CRUD | [Campaign API](CAMPAIGN-API.md) covers `GET /auth/me`, campaign list/detail/create/update/archive, lifecycle actions, and `GET /dashboard/summary`. Supabase SDK handles sign-up, sign-in, and logout. |
| Creator profiles, social accounts, forms and applications | [Creator and application API](CREATOR-APPLICATION-API.md) includes profile PATCH, account management, GET/PUT application forms, application submission, reads and withdrawal. |
| Admin selection | [Admin application API](ADMIN-APPLICATION-API.md) covers lists, applicant statistics, detail, notes, status, history and selection. |
| Execution | [Execution API](EXECUTION-API.md) covers assignments and progress, deliverables, versions, review queue and decisions. |
| Finance | [Finance API](FINANCE-API.md) covers budget and summary, fees, expenses, payments, outstanding amounts and history. |
| Notifications | [Notification API](NOTIFICATION-API.md) covers inbox, read/archived state, preferences, activity, queue processing and retries. |
| Analytics and export | [Analytics API](ANALYTICS-API.md) covers dashboard sections, reports and trends, plus downloads. Report requests use the same database authorization for JSON, CSV and Excel XML. |

Legacy endpoints keep their existing contracts:

| Method and URL | Contract |
| --- | --- |
| `GET /api/config` | Public provider availability flags. |
| `POST /api/profiles/fetch` | Supabase-authenticated JSON with `{"url":"https://www.tiktok.com/@example"}`. Returns `{"profile":{...}}` or a provider error. An `AUTH_REQUIRED` response can contain an authorization URL. |
| `GET /api/oauth/tiktok/callback`, `GET /api/oauth/instagram/callback` | Provider redirect with signed or locally stored `state` and `code` or provider error. Returns an HTML popup response and posts only to the configured app origin. Invalid or reused state returns 400. |

Upload binary files directly to Supabase Storage with the authenticated SDK using the bucket, owner-prefixed path and content restrictions in the creator, execution and finance guides. Send only the returned object path in JSON. Storage documents are private.

## Vercel and Supabase staging checklist

1. Verify the existing Supabase project and record schema, migration history, RLS policies, role assignments and bucket limits. The three historical November SQL files share a migration version prefix. The local test applies them as ordered SQL files, not via Supabase migration tracking. Reconcile their version history before using the CLI. Do not rerun the historical example data script in a live database. Apply only outstanding reviewed changes in staging first.
2. Preserve the root Vercel project and its existing frontend build/output settings. Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` server-side. Set the matching browser project values using `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Never set provider or replay secrets under `VITE_`. Use [backend/.env.example](.env.example) for placeholders.
3. Set production `APP_ORIGIN` to the exact HTTPS frontend origin. When split-host routing is used, set `API_ORIGIN` to the exact API origin and register the exact `/api/oauth/<provider>/callback` URL with the provider. Configure only the active provider's backend credentials, graph version and redirect variables from the environment example. Keep the mock provider disabled in production.
4. Apply the Phase 8 security migration. Set `API_RATE_LIMIT_ENABLED=true` and provision a different high-entropy `OAUTH_STATE_CLAIM_SECRET` per environment. Store only its SHA-256 hex digest in `oauth_replay_configuration.claim_secret_hash` through a trusted operator session. Configure these together before rollout. Verify a second callback with the same signed state returns 400 and provider callbacks continue working.
5. Assign and confirm real dashboard operator roles before applying the legacy admin-only cutover. Verify both legacy and versioned APIs with an admin and two creator accounts. Test hosted Storage uploads and downloads, Cron processing after optional scheduler setup, application and finance mutations, and CSV/XML downloads. Add edge limits and verify logs exclude request bodies and secrets.
6. Confirm which source the dashboard will use during frontend integration. The current dashboard writes legacy JSONB. The versioned records are separate after backfill, so edits made on one surface do not generally sync to the other. Plan that cutover before treating the new dashboard as authoritative.

No production deployment, migration, scheduler activation, or environment change is included in Phase 8.
