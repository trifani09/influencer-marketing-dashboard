# Shared API and Database

## API contract and trust model

All routes below already exist in the inspected implementation. The versioned API forwards the caller's Supabase bearer token to PostgREST, so PostgreSQL sees the same user and applies RLS/RPC authorization. The Node layer also verifies the token. No service-role key is used by the checked-in API.

Success responses generally use `{ "data": ... }`; errors use `error.code` and `error.message`. Treat the route modules as authoritative and the existing backend Markdown guides as supporting documentation.

## Public website candidates

| Existing route | Auth | Intended website use | Database enforcement |
| --- | --- | --- | --- |
| `GET /api/v1/campaigns` | None; optional valid bearer token | List currently open campaigns | Anonymous RLS returns only non-archived campaigns in an active registration window; admins can see all non-archived rows |
| `GET /api/v1/campaigns/:id` | None; optional valid bearer token | Campaign detail | Same `campaign_details` RLS |
| `GET /api/config` | None | Only if the website needs to display social-profile provider availability | Returns provider configuration status; not general site configuration |

`GET /api/v1/campaigns` returns at most 100 records per page. Do not use dashboard/report endpoints to populate public marketing pages.

`POST /api/profiles/fetch` exists but requires a signed-in user and is designed for the authenticated profile-import flow. Its TikTok/Instagram callback routes are also part of that dashboard popup flow, not public campaign discovery.

## Authenticated creator/shared workflow routes

These existing routes may support a future authenticated creator area, but the recommended boundary is to link into the dashboard rather than duplicate the workflows on the public website:

- `/api/v1/auth/me`
- `/api/v1/creator/profile` and its `/social-accounts` routes
- campaign `/application-form` reads
- `/api/v1/applications` including detail and withdrawal
- creator-visible assignments, deliverables, submissions, and reviews
- `/api/v1/creator/finances`
- `/api/v1/notifications` and `/api/v1/notification-preferences`
- `/api/v1/creator/analytics` and its campaign/deliverable sections
- creator-scoped report/export routes

All require `Authorization: Bearer <Supabase access token>`. Ownership and role checks are enforced in RLS and/or guarded RPCs.

## Dashboard-exclusive routes

The following existing groups are operational or admin-only and must remain in the dashboard:

- campaign create/update/archive/lifecycle actions under `/api/v1/campaigns`
- `/api/v1/dashboard/summary` and `/api/v1/dashboard/*` analytics
- admin creator directory and creator management under `/api/v1/creators`
- application form configuration, admin application lists, decisions, notes, selection, and statistics
- assignment creation/management, task management, submission queue, and review actions
- campaign budgets, financial summaries, creator fees, expenses, payments, and financial history
- `/api/v1/admin/notification-events` and `/api/v1/admin/activity`
- platform, campaign, creator-selected, and financial admin analytics/reports/exports

The database functions behind these routes check `public.noor_role() = 'admin'`; hiding links is not sufficient.

## CORS and rate limits

The versioned and legacy APIs allow exactly the origin in `APP_ORIGIN`. The versioned API supports `GET, POST, PUT, PATCH, DELETE, OPTIONS`; the legacy profile API allows `GET, POST, OPTIONS`. A second public frontend origin is not currently supported by CORS.

Recommended options:

1. For anonymous campaign reads, proxy through a server-side function in the website deployment; or
2. make a separately reviewed backend change that parses an explicit allow-list of exact website/dashboard origins.

Do not reflect arbitrary origins or use `*` for credentialed requests. `API_RATE_LIMIT_ENABLED=true` activates database-backed limits for profile, write, and report buckets after the security migration is applied. Public campaign GETs do not currently use that database-backed limiter; apply CDN/WAF caching and abuse controls at deployment if needed.

## Database inventory by integration relevance

### Shared/public-facing domain

- `campaign_details`: canonical versioned campaign fields; anonymous reads are limited to open registration windows.
- `shared_campaign_records`: legacy JSONB rows, still written when a versioned campaign is created. The frontend and versioned workflow can diverge because legacy and new edits are independent.
- `campaign_questions`, `campaign_deliverable_options`: authenticated application-form configuration; creators see only forms allowed by policy.
- `campaign_applications` and related answer/choice/file/history tables: creator-owned and admin-visible workflow records.
- `creator_profiles`, `creator_social_accounts`, `creator_portfolio_files`: shared identity/profile data keyed to the Supabase user UUID.

### Dashboard operations

- assignment, execution deliverable, submission, file, review, and assignment-note tables
- campaign expense, creator fee, payment, and financial history tables
- notification preference/event/inbox and platform activity tables
- campaign performance measurements and reporting views
- `user_roles`
- backend security-control tables for API windows and OAuth replay protection

### Legacy data

`shared_creator_records` and `shared_campaign_records` initially grant broad authenticated access in the first migrations. The checked-in `supabase/cutover/admin_only_shared_records.sql` adds restrictive admin-only policies and revokes anonymous grants. Treat the cutover as required before declaring the legacy tables creator-safe, but verify whether it has actually run in each environment.

## RLS and permission review

Static review of the checked-in SQL found:

- RLS enabled on the application tables listed above.
- Direct writes generally revoked from `anon` and `authenticated`; writes use role/ownership-checked `security definer` functions.
- `campaign_details` grants SELECT to `anon` and `authenticated`, with a permissive open-campaign policy and an authenticated admin policy.
- creator profile/application/execution policies use `auth.uid()` ownership or `noor_role() = 'admin'`.
- raw finance/audit and performance measurement reads are admin-only; personal finance uses a narrow RPC projection.
- notifications and preferences are owner-only even for admins; notification events and activity are admin-only.
- private Storage buckets use owner paths and restrictive validation/read policies; workflow-linked admin reads are allowed by helper functions.
- security-definer functions generally set an empty search path and have explicit grants/revokes.

Items requiring hosted verification:

- migration and cutover history matches source control;
- no extra permissive policies or grants exist in the live project;
- Storage buckets/policies and object ownership work with hosted Supabase;
- all function overload grants are correct after upgrades;
- representative anonymous, creator, cross-creator, and admin requests produce the expected status/data.

## Public inquiries

No inquiry/contact/lead table, RPC, or API endpoint exists. Therefore the website cannot currently create dashboard inquiries through this backend.

If this integration is required, implement it as a separately reviewed backend/database phase. At minimum define:

- a dedicated inquiry record with status, timestamps, contact fields, source, consent/retention metadata, and optional campaign reference;
- server-side validation, rate limiting, spam/bot protection, request-size limits, and safe logging;
- anonymous insert through a narrowly scoped server endpoint or guarded RPC, never broad anonymous table access;
- admin-only reads/updates and no creator access by default;
- an audit trail and retention/deletion policy.

The public website should not insert directly into operational campaign/application tables. Until the new contract is implemented, keep inquiry handling outside this dashboard or explicitly mark it unavailable.
