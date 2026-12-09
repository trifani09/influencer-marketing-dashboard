# P0.1 staging readiness

| Classification | Meaning |
| --- | --- |
| Verified | Confirmed in the repository or local workspace. Hosted verification is identified explicitly where applicable. |
| Not verified | No evidence currently establishes the hosted result. |
| Blocked | A prerequisite is unavailable for the hosted check. |
| Requires manual configuration | An authorized operator must confirm or configure the setting on staging. |

## Environment inventory

| Item | Classification | Evidence or next action |
| --- | --- | --- |
| Dedicated Vercel staging environment | Not verified | No local Vercel project link or staging identifier was found. Ask an operator for the team, project, staging environment or Preview branch, stable HTTPS URL, and deployment protection settings. |
| Dedicated staging Supabase project | Not verified | Local frontend and backend environment files exist, but no local Supabase project link or verified staging project reference was found. Confirm the project reference and its separation from production before using any credentials. |
| Hosted configuration inspection | Blocked | No confirmed staging target or authorized hosted configuration access was available. Collect redacted evidence from each dashboard or have an authorized operator inspect it. |
| Vercel build and function layout | Verified | Repository root config installs and builds from `frontend`, outputs `frontend/dist`, and has legacy and v1 functions under `api/`. |
| SPA rewrites | Verified | Local `vercel.json` rewrites `/admin/:path*` and `/creator/:path*` to `/index.html`. Verify both bare role roots and nested URLs on the deployed revision. API and static asset paths are outside those rules. |
| Hosted rewrite and deployment behavior | Not verified | Run the hosted cases for the approved SHA and record the deployment URL and results. |

## Configuration checklist

| Setting | Classification | Expected staging configuration |
| --- | --- | --- |
| Browser Supabase | Requires manual configuration | Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to the staging project URL and browser-safe publishable/anon key. |
| API Supabase | Requires manual configuration | Set server-side `SUPABASE_URL` and `SUPABASE_ANON_KEY` to the same staging project. The API verifies bearer tokens against that project. |
| API base | Requires manual configuration | Prefer same-origin and leave `VITE_API_URL` empty. For an approved split deployment use the exact HTTPS API origin without an `/api` suffix. |
| CORS and popup target | Requires manual configuration | Set `APP_ORIGIN` to the exact HTTPS dashboard origin. The API supports a single origin. For split deployment, verify preflight from that origin and rejection of an unlisted origin. Use a stable staging alias for origin-bound flows. |
| Supabase Auth redirects | Requires manual configuration | Confirm the staging Site URL and allowed redirect URLs. Signup uses the dashboard origin as `emailRedirectTo`; allow that exact HTTPS origin and verify email confirmation. Password recovery and cross-origin SSO are outside P0. |
| Social OAuth callbacks | Requires manual configuration | If enabled, register exact HTTPS API callbacks `/api/oauth/tiktok/callback` and/or `/api/oauth/instagram/callback`. Use `TIKTOK_REDIRECT_URI`, `META_REDIRECT_URI` (Business Discovery), or `INSTAGRAM_REDIRECT_URI` (Instagram Login), and set `API_ORIGIN` to the API origin for callback validation. Record disabled providers as outside the acceptance scope. |
| Optional provider/security settings | Requires manual configuration | Match the selected `PROFILE_PROVIDER` and provider-specific server settings to `backend/.env.example`. Hosted production-mode code rejects the mock provider. Enable `API_RATE_LIMIT_ENABLED` only after verifying its migration. If enabling replay protection, provision the staging-only `OAUTH_STATE_CLAIM_SECRET` and verify matching database configuration through the operator. |
| Secret placement | Verified | The checked-in browser configuration expects public project values and an optional API origin. Keep service-role keys, provider secrets, and replay secrets out of `VITE_*` variables. Hosted variable scopes and bundle contents remain **Not verified**. |

Before hosted testing, record the approved staging project and URL, Supabase project reference, deployed SHA, and the operator who confirmed environment isolation. Use test fixtures and redact credentials, bearer tokens, and private creator data. Deployment and any configuration changes require authorization.

Sources: [Vercel configuration](../../vercel.json), [frontend variable template](../../frontend/.env.example), [backend variable template](../../backend/.env.example), [deployment guide](../integration/DEPLOYMENT_CONFIGURATION.md), and [shared Auth](../integration/SHARED_AUTHENTICATION.md).
