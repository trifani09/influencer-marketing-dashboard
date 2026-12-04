# Deployment Configuration

## Recommended Vercel structure

Create separate Vercel projects connected to the two existing GitHub repositories:

| Vercel project | Source | Suggested domain | Responsibility |
| --- | --- | --- | --- |
| Noor website | Public website repository | `www.example.com` (or apex) | Marketing/public experience |
| Noor dashboard | Dashboard repository | `app.example.com` | Vite dashboard plus `/api/*` Vercel Functions |

The dashboard repository already builds with root `vercel.json`: install from `frontend`, build the Vite app, and publish `frontend/dist`. Files under `api/` expose the Node backend. Keep the API same-origin with the dashboard unless there is a strong reason to create a third Vercel project.

Alternative separate domains are supported, but they increase Auth redirect, CORS, cookie/session, CSP, and provider callback configuration work. Subdomains under one controlled parent are operationally simpler, although the current local-storage Supabase session is still origin-scoped.

## Dashboard frontend variables

Set in the dashboard Vercel project for Preview and Production as appropriate:

| Variable | Exposure | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | Public | Shared Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Public | Shared browser-safe anon/publishable key |
| `VITE_API_URL` | Public, optional | Public API origin only when the frontend does not call same-origin `/api` |

No secret may use a `VITE_` prefix.

## Dashboard API/server variables

Set only in the dashboard Vercel project's server environment:

| Variable | Required when | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | Always | Same shared Supabase project URL |
| `SUPABASE_ANON_KEY` | Always | Server uses caller bearer tokens with PostgREST/Auth; this is not a service-role key |
| `APP_ORIGIN` | Always in production | Exact allowed frontend origin and OAuth popup target; current code supports one origin |
| `API_ORIGIN` | Provider OAuth is enabled | Exact public API origin used to validate callback configuration |
| `PROFILE_PROVIDER` | Profile import is enabled | `official` or approved `third-party`; production rejects mock behavior |
| `API_RATE_LIMIT_ENABLED` | After security migration rollout | Enables database-backed API limits when set to `true` |
| `OAUTH_STATE_CLAIM_SECRET` | Stateless OAuth replay protection is enabled | Backend-only secret whose SHA-256-derived configuration must match the database setup |
| TikTok client key, secret, redirect URI | TikTok import enabled | Provider configuration; secret remains server-only |
| Meta/Instagram app IDs, secrets, redirect URIs, API versions, optional page ID | Instagram import enabled | Provider configuration; secrets remain server-only |
| `CREATOR_DATA_PROVIDER_URL`, `CREATOR_DATA_PROVIDER_TOKEN` | Approved third-party provider enabled | Server-only provider endpoint/token |

`PORT` is only needed for the standalone local Node server, not normal Vercel Functions.

Use the exact variable names in `backend/.env.example`; do not copy server values into `frontend/.env`.

## Public website variables

The website repository was not available, so its exact framework variable names cannot be verified. Conceptually it needs only:

- the same public Supabase URL and anon/publishable key, if it performs Auth;
- the public dashboard URL for sign-in/apply links;
- the public API URL or, preferably, a server-side proxy target for open campaign reads.

If the website has server functions, keep any anti-spam provider secret or future inquiry credential in server-only variables. The website does not need a Supabase service-role key for the documented integration.

## Prohibited frontend values

Never expose any of the following in either browser bundle:

- Supabase service-role/secret key
- database password or direct connection string
- TikTok, Meta, or Instagram client/app secret
- third-party creator-data provider token
- `OAUTH_STATE_CLAIM_SECRET`
- webhook signing secrets, email provider secrets, or future inquiry anti-spam secrets

The anon/publishable key is intentionally browser-safe only when RLS and grants are correct.

## Domain, CORS, and callbacks

For `www.example.com` plus `app.example.com`:

- Set `APP_ORIGIN=https://app.example.com` for the existing dashboard/API pairing.
- Point provider redirect URIs to the dashboard API, for example the existing `/api/oauth/tiktok/callback` and `/api/oauth/instagram/callback` paths.
- Register those exact HTTPS callback URLs with each provider.
- Add approved website/dashboard Auth callback URLs to Supabase.
- For public website API calls, use a website server proxy or implement an exact multi-origin allow-list in the backend. Simply changing `APP_ORIGIN` to the website would break dashboard cross-origin/OAuth behavior.

Preview deployments need dedicated allowed redirect/callback strategy. Do not use unconstrained wildcard redirects if avoidable, and do not point production provider callbacks at previews.

## Deployment sequence without production changes

1. Create or select non-production Supabase and Vercel Preview environments.
2. Compare migration history and apply migrations in timestamp order in staging; review the admin-only legacy cutover separately.
3. Create distinct creator and admin test users and assign the admin role through a trusted channel.
4. Configure preview environment variables and Supabase Auth redirects.
5. Deploy both repositories independently to previews.
6. Test anonymous campaign reads, shared-account sign-in, role isolation, private Storage, CORS, and any enabled provider OAuth.
7. Record required production variable/redirect changes for an approved maintenance action; this documentation task does not apply them.

## Release verification

- Vercel browser bundles contain only public variables.
- `/api/v1/campaigns` works anonymously and does not expose drafts/closed/archived campaigns.
- `/api/v1/auth/me` rejects missing/expired tokens and resolves expected roles.
- creator-to-creator and creator-to-admin access tests fail safely.
- website links land on the intended dashboard path without credentials in the URL.
- both production domains use HTTPS and are registered in Supabase Auth.
- OAuth popup messages target the exact dashboard origin.
- API logs and error responses contain no bearer tokens or secrets.
- Production remains unchanged until the staging evidence is reviewed and an explicit rollout is approved.
