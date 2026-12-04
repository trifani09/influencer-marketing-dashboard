# Noor Website Integration Plan

## Scope and evidence

This plan keeps the Noor Creative public website and the Influencer Marketing Dashboard in separate repositories and deployments. It does not require a frontend change, production configuration change, repository merge, or stack migration.

The assessment is based on the dashboard repository as inspected on 2026-12-04:

- `backend/app.js`, `backend/campaign-api.mjs`, and the domain route modules
- `backend/auth.js` and `backend/security-controls.mjs`
- `api/` Vercel function entry points and `vercel.json`
- `frontend/src/Auth.tsx` and both `.env.example` files
- migrations from `supabase/migrations/20261127_*` through `20261221_*`
- checked-in cutover scripts under `supabase/cutover/`

This is a static repository verification. It proves what the checked-in implementation intends; it does not prove that every migration, cutover, Auth redirect, Storage policy, or Vercel variable is present in production. Confirm those items in a non-production Supabase project and Vercel preview before rollout.

## Target platform boundary

| Component | Responsibility | Repository/deployment |
| --- | --- | --- |
| Public website | Marketing pages, public campaign discovery, sign-in/sign-up entry points, and optionally a future inquiry form | Noor Creative Public Website |
| Dashboard | Authenticated creator workspace and admin operations | Influencer Marketing Dashboard |
| Node API | Public campaign reads plus authenticated creator/admin workflows | Dashboard repository, deployed as Vercel Functions |
| Supabase | One Auth tenant, PostgreSQL/RLS, and private Storage | One shared Supabase project |

The website should consume the existing public API only for data that is already public. Authenticated operational features should deep-link to or run in the dashboard. Both frontends must use the same Supabase project URL and browser-safe anon/publishable key.

## What is already supported

- One Supabase Auth session model using email/password in the dashboard.
- Server-side access-token verification through Supabase `/auth/v1/user`.
- Database roles: `admin` and `creator`; authenticated users default to `creator`, while admins are explicitly assigned in `public.user_roles`.
- Anonymous reads of currently open campaigns through `GET /api/v1/campaigns` and `GET /api/v1/campaigns/:id`.
- Authenticated creator profile, application, assignment, finance, notification, and analytics workflows.
- Admin-only campaign management, application review, execution, finance, operational notification, and platform reporting workflows.
- RLS and guarded `security definer` RPCs for the versioned API data model.
- Separate Vercel frontend build and API functions in the dashboard repository.

## What still needs implementation or operational confirmation

1. Configure the public website to use the same Supabase project and an agreed redirect/deep-link flow. The website repository was not present here, so its current Auth implementation cannot be verified.
2. Decide whether sign-up lives on the website, dashboard, or both. Either is valid if both call the same Supabase project; avoid building a second user store.
3. Add both production/preview origins to Supabase Auth redirect allow-lists. The dashboard currently uses `emailRedirectTo: window.location.origin`.
4. Resolve API CORS for two frontends. The API currently accepts exactly one `APP_ORIGIN`; it cannot simultaneously allow both website and dashboard origins. Same-origin calls from the dashboard work, but direct cross-origin website calls need either a safe multi-origin backend change or a website-side server proxy.
5. Confirm the migrations and `supabase/cutover/admin_only_shared_records.sql` are applied. The repository alone cannot confirm live state.
6. Implement inquiry persistence if the public website needs inquiries in the dashboard. No inquiry table, RPC, or API route exists today.
7. Wire dashboard UI to the versioned workflows as required. Existing backend documentation notes that some creator/application screens were not yet wired when authored.
8. Run preview/staging smoke tests for Auth redirects, anonymous campaign visibility, role isolation, private Storage, OAuth callbacks, and CORS before production changes.

## Recommended user journeys

### Visitor to creator

1. A visitor browses marketing content and open campaigns on the public website.
2. The website links to the dashboard with a relative intent such as `returnTo` or campaign identifier. Treat it only as navigation state; validate it against an allow-list before redirecting.
3. The dashboard restores an existing Supabase session or shows its sign-in/sign-up screen.
4. After authentication, the dashboard calls `GET /api/v1/auth/me`. A new signed-in user resolves to `creator` unless an operator already assigned `admin` in `user_roles`.
5. The creator completes their profile and application in the dashboard. The same Supabase `auth.users.id` owns all related records, so no duplicate platform account is created.

### Admin

Admins sign in through the same Supabase project and dashboard. Role elevation must be an operator-controlled database action, never a browser-provided sign-up field or user-editable metadata value. The dashboard should route based on the server-resolved role from `/api/v1/auth/me`; database RPCs and RLS remain the enforcement boundary.

## Integration phases

1. **Inventory and staging:** compare deployed Supabase migrations, roles, policies, buckets, Auth providers, redirect URLs, and Vercel variables with this repository.
2. **Shared Auth configuration:** point the website at the same project, register preview and production redirect URLs, and test account reuse.
3. **Public data integration:** consume only existing anonymous campaign endpoints. Prefer a server-side website proxy if the website and API are cross-origin and no backend CORS change is planned.
4. **Navigation integration:** add website-to-dashboard links that carry no credentials or sensitive data.
5. **Inquiry design, if required:** choose a schema, retention policy, abuse controls, admin workflow, and RLS model; implement and review these separately. Until then, inquiries cannot enter this dashboard database.
6. **Security acceptance:** test anonymous, creator, admin, expired-token, wrong-origin, and cross-user cases in preview/staging.

## Acceptance criteria

- An account created in either approved entry point signs into the dashboard without another registration.
- Open campaigns are visible anonymously; drafts, closed campaigns, and archived campaigns are not.
- A creator cannot read another creator's records or invoke admin mutations.
- An admin can use the required management endpoints after an explicit `user_roles` assignment.
- Neither frontend contains a service-role key, OAuth secret, provider token, or replay-control secret.
- Cross-origin behavior is intentionally configured and tested for both production and previews.
- Inquiry behavior is either explicitly out of scope or implemented through a separately reviewed backend/database change.

See [SHARED_AUTHENTICATION.md](./SHARED_AUTHENTICATION.md), [SHARED_API_AND_DATABASE.md](./SHARED_API_AND_DATABASE.md), and [DEPLOYMENT_CONFIGURATION.md](./DEPLOYMENT_CONFIGURATION.md).
