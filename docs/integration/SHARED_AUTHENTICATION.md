# Shared Authentication

## Existing implementation

The dashboard browser creates a Supabase client from `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. It persists sessions in local storage, refreshes tokens, detects Auth results in the URL, and supports email/password sign-in and sign-up. Sign-up uses the dashboard origin as `emailRedirectTo`.

The Node API accepts `Authorization: Bearer <access-token>` and verifies it against the same project's `/auth/v1/user` endpoint using `SUPABASE_URL` and `SUPABASE_ANON_KEY`. It does not trust a role supplied by the browser.

`public.noor_role()` resolves the current database-authenticated user as follows:

- no authenticated user: `null`
- explicit row in `public.user_roles`: that row's `admin` or `creator` value
- otherwise: `creator`

The function is `security definer`, has an empty search path, and is executable only by `authenticated`. Direct access to `user_roles` is revoked from `anon` and `authenticated`.

## Shared flow

Both applications must use the same Supabase project URL and anon/publishable key. Supabase Auth then remains the single identity store, keyed by `auth.users.id`.

1. The website may offer sign-in/sign-up or may send the visitor to the dashboard to authenticate.
2. Both entry points call the same Supabase Auth tenant. An existing email must sign in or recover its password; the applications must not maintain a second credentials table.
3. A link to the dashboard does not copy tokens between origins. The dashboard restores its own Supabase browser session. Local-storage sessions are origin-scoped, so a session created on `www` is not automatically readable by `app`.
4. If seamless cross-subdomain SSO is mandatory, implement and security-review a server-mediated one-time handoff or move authentication to one canonical origin. Do not put access/refresh tokens in query strings. This capability is not present in the repository today.
5. After sign-in, call `GET /api/v1/auth/me` and use its `role` for navigation. Continue to rely on RLS/RPC checks for authorization.

The simplest supported rollout is a canonical Auth UI on the dashboard: the public website links to the dashboard, and returning users reuse the dashboard's persisted session. Users have one Supabase account even though an unauthenticated browser may need to sign in again when moving between different origins.

## Roles and provisioning

### Creator

Every authenticated user without an explicit elevated row resolves to `creator`. Creator-owned rows use `auth.uid()` in RLS and guarded RPCs. Creating a creator profile is separate from creating the Auth user and does not create another login.

### Admin

Admin access requires a trusted operator to insert or update `public.user_roles` using a protected operational channel such as the Supabase SQL editor or a future server-only administration process. Do not expose a frontend role selector, allow users to update the table, or infer admin from email/domain alone.

Before applying the checked-in shared-record cutover, at least one verified Auth UUID must have an admin row; the cutover script enforces that precondition.

## Redirect configuration

Configure Supabase Auth with exact, HTTPS production URLs and required Vercel preview patterns for:

- the public website callback, only if the website performs Auth;
- the dashboard origin, currently used by `emailRedirectTo`;
- password recovery and any future OAuth callback pages.

Validate post-login destinations against a fixed set of local paths or approved origins. Never accept an arbitrary `returnTo` URL.

Social-profile OAuth in `backend/app.js` is separate from Supabase login. TikTok/Instagram callback routes return data to the dashboard popup and require exact provider callback URIs plus `APP_ORIGIN`; they do not create Noor accounts.

## Authorization matrix

| Capability | Anonymous | Creator | Admin |
| --- | ---: | ---: | ---: |
| View currently open campaigns | Yes | Yes | Yes |
| View own creator/application/execution records | No | Yes | Yes where policy permits admin |
| Manage campaigns/applications/execution/finance | No | No | Yes |
| View own notifications/preferences | No | Yes | Yes, but only their own inbox/preferences |
| View platform/admin reports and activity | No | No | Yes |

## Security requirements

- Browser applications use only the Supabase anon/publishable key.
- API requests send the current short-lived access token in the Authorization header.
- Never place `SUPABASE_SERVICE_ROLE_KEY`, provider secrets, database passwords, or `OAUTH_STATE_CLAIM_SECRET` in a `VITE_*` variable.
- Role checks in UI are usability controls, not security boundaries.
- Sign-out is origin-local in the current browser implementation. Document this behavior if both origins expose Auth UI.
- Use HTTPS outside local development and do not log access or refresh tokens.

## Verification checklist

- Create a creator in staging and confirm `/auth/me` returns `creator` without a `user_roles` row.
- Assign a separate known user `admin` and confirm admin endpoints work.
- Confirm a creator receives 403 from admin RPC-backed operations and cannot read another creator's rows via direct Supabase REST.
- Test email confirmation, password recovery, expired tokens, sign-out, and preview/production redirect URLs.
- Test navigation between website and dashboard and record whether re-authentication is expected for the chosen domain structure.
