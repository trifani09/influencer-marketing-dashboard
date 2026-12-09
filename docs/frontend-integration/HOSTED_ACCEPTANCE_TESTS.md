# P0 hosted acceptance tests

**Blocked.** The hosted suite requires a confirmed staging URL and deployed P0 revision, an isolated Supabase project with verified policies, and authorized test accounts. The cases below are **Not verified** on hosted infrastructure. Local P0 tests cover route resolution and mocked API responses, and do not validate hosted Auth or rewrites.

## Test accounts

| Fixture | Classification | Requirement |
| --- | --- | --- |
| Admin | Requires manual configuration | One email-confirmed staging account with a verified Auth UUID and an operator-confirmed explicit `admin` mapping in `public.user_roles`. Confirm `GET /api/v1/auth/me` with its bearer returns its actual UUID and `admin`. |
| Creator A | Requires manual configuration | One email-confirmed staging account with a matching complete creator profile, including full name and email. Confirm `auth/me` returns its UUID and `creator`. |
| Creator B | Requires manual configuration | A second distinct email-confirmed staging account with its own records for isolation testing. Confirm `auth/me` returns `creator`. Use an approved fixture without a creator profile for the incomplete-profile case, or run that case before an authorized operator provisions B's profile. |

Default Creator resolution without an elevated role and the separate creator profile model are **Verified** in the repository. Provisioning accounts, adding fixture data, and changing role mappings require explicit authorization. The P0 UI exposes profile status only.

## Cases

| ID | Classification | Procedure and pass criteria |
| --- | --- | --- |
| A01 | Not verified | Sign in as Admin from `/`. Confirm `auth/me` is 200 and returns the correct identity and role. Land at `/admin`, see Admin navigation, and load existing campaign and influencer views. |
| A02 | Not verified | Sign in separately as Creator A and B from `/`. Land at `/creator`, see Overview and My profile, and confirm their differing profile state when applicable. No legacy Admin views or requests should mount. |
| A03 | Not verified | As Creator open `/admin/campaigns` directly. As Admin open `/creator/profile`. Expect the Forbidden view in each direction. Test an unknown path inside the active role namespace and expect Page not found. |
| A04 | Not verified | As each role hard-refresh its root and nested route, then use browser back/forward across its navigation. Expect the SPA document and the intended role page after session restoration. |
| A05 | Not verified | In a fresh signed-out browser open `/admin/campaigns` or `/creator/profile`, then sign in as the matching role. Expect the original pathname. Repeat with an opposite-role account and expect Forbidden. Supply an external `returnTo` query parameter and confirm it does not change the destination. Test signup email confirmation separately against the configured dashboard origin. |
| A06 | Not verified | Verify a protected API request with missing, invalid, and expired staging access tokens returns 401. In the browser exercise expiry with a valid refresh session, then with an invalid or revoked refresh session. Confirm authenticated reads recover with fresh credentials when possible and protected content remains gated when reauthentication is required. Supabase SDK auto-refresh may act before the API client sees a 401. |
| A07 | Not verified | Use Creator A's bearer on `GET /api/v1/dashboard/summary`. Expect 403 and no Admin data. Verify a 403 causes no token refresh in the frontend when encountered during its access checks. |
| A08 | Not verified | Using the browser-safe key and Creator A's bearer, read A's own known profile and attempt a read filtered to B's known UUID. B must not be visible. Using anonymous and Creator credentials, read the two legacy tables against known test fixtures and confirm no legacy rows are accessible. Confirm the Admin can read the authorized fixtures. An empty RLS-filtered result can be a pass; an empty fixture set is inconclusive. |
| A09 | Not verified | Verify staging deployment SHA and environment scope. Request both role roots and nested routes directly. Confirm scripts and styles load, API paths return JSON rather than the SPA document, and no sensitive variables are present in the browser bundle. Record any deployment-protection redirects separately from dashboard Auth. |
| A10 | Not verified | Verify configured CORS behavior and, if enabled, exercise each staged provider OAuth callback using an approved test account. Confirm the callback points to staging and the popup reports only to the configured dashboard origin. |

For each run record timestamp, deployment SHA, case ID, account alias, expected and actual result, sanitized HTTP status/request ID where available, and pass/fail or blocker. Use isolated browser sessions for each identity.

Sources: [P0 workspace](../../frontend/src/Workspace.tsx), [route resolution](../../frontend/src/routes.ts), [API client](../../frontend/src/api.ts), and [backend contract](../../backend/FINALIZATION.md).
