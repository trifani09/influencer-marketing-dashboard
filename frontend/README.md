# Influencer Marketing Dashboard

React/Vite frontend in this folder and a Node.js profile API in [`../backend/`](../backend/). The API has no extra runtime package dependencies. Provider credentials stay on the backend. The API can run locally as an HTTP server or deploy as Vercel Functions from the repository root.

## Run locally

1. Install packages with `npm install`.
2. Copy this folder's `.env.example` to `frontend/.env` and `../backend/.env.example` to `backend/.env`; add your Supabase project values to both.
3. Start the frontend with `npm run dev`.
4. In a second terminal, start the profile API with `npm run dev:api`.
5. Run automated API/provider tests with `npm test`; create a production frontend bundle with `npm run build`.

Vite proxies `/api` requests to `localhost:3001` for local development. See [`../backend/README.md`](../backend/README.md) for separate deployment configuration. Influencer records, campaigns, and campaign assignments are stored in shared Supabase tables. On first load, saved influencer and campaign records are copied from that user's browser storage into Supabase without overwriting existing shared records. OAuth tokens are exchanged and used on the server, then discarded; this implementation does not persist provider tokens. Refreshing an official-API profile therefore asks the account owner to authorize again.

## Public legal pages

The bilingual Privacy Policy and Terms of Service are available as static pages at `/privacy.html` and `/terms.html`. They are linked from the sign-in page and included in the Vite production output. Review the content against the actual deployment and applicable requirements before submitting the app for third-party review.

## Login setup

The dashboard uses Supabase Auth email/password sign-in. Create a Supabase project and enable email authentication. Add the project URL and publishable/anon key to `frontend/.env` as `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`; add the same values to `backend/.env` as `SUPABASE_URL` and `SUPABASE_ANON_KEY`. These are public project values, not service-role secrets. Never put a service-role key in the frontend. Add `http://localhost:5173` to Supabase Auth's allowed redirect URLs for local signup confirmation. New users may need to confirm their email before signing in.

The backend checks the Supabase access token for profile-import requests. Authentication accounts are managed by Supabase. Shared creator and campaign records require the SQL migrations described below.

### Shared creator records

Before using the shared workspace, open the Supabase project's **SQL Editor** and run [`20261127000100_shared_creator_records.sql`](../supabase/migrations/20261127000100_shared_creator_records.sql) and [`20261127000000_shared_campaign_records.sql`](../supabase/migrations/20261127000000_shared_campaign_records.sql). These create the shared tables and grant authenticated users read, insert, and update access through row-level security. As configured, every signed-in account in this Supabase project can view and edit shared creator details, including contact information and rate cards, and shared campaigns. There is no delete policy. Apply workspace-level access controls before using this setup for data that should not be visible to every account.

Existing browser-local influencer and campaign records are migrated the first time each account opens the updated app in that browser. Each teammate should sign in from the browser/device where their previous records were saved so those records can be copied into the shared workspace. Duplicate creators are matched by platform and handle; duplicate campaigns are not overwritten. The four built-in sample campaigns are excluded from migration.

To replace those sample campaigns with the profile-based draft for `@zhanglimei`, first ensure that creator is present in `shared_creator_records` (open the updated app in the browser where the saved profile exists and sign in), then run [`20261127000200_zhanglimei_example_campaign.sql`](../supabase/migrations/20261127000200_zhanglimei_example_campaign.sql) in SQL Editor. It removes the four known sample campaign rows, cleans their IDs from creator assignments, creates one Beauty & Lifestyle draft with brand and budget left undecided, and assigns the draft to that Instagram creator. New campaign assignments are saved on shared creator records, so creator counts and details sync across signed-in devices after reload.

Edit a campaign from its **⋯** menu on the Campaigns card or open **View campaign** and select **Edit campaign**. Campaign edits update the shared Supabase record; leave the budget blank while it is undecided.

The Influencers directory has columns for total and average views across the latest seven videos with available view counts, rate card in IDR, CPM, CPM indicator, and a contract recommendation. Use the row's three-dot action to open creator details, then **Edit rate card**. CPM is `rate card / average views × 1,000`; the recommendation is Yes for “Sangat Bagus” and “Bagus,” No for the other CPM bands, and unavailable when the rate or views are missing. Instagram Login does not provide media view counts in this implementation, so its CPM may remain unavailable.

## Profile import behavior

- The **Add influencer** header action opens the TikTok/Instagram URL importer. Platform detection and strict URL validation happen in the browser for feedback and again on the server for enforcement.
- `POST /api/profiles/fetch` returns a real profile only when a configured provider can return it. Missing credentials return `SETUP_REQUIRED`; official APIs return an authorization link when the account owner has not yet consented.
- Local OAuth state is random, short-lived, and one-use in server memory. Vercel Functions use short-lived HMAC-signed state so the callback can be handled by another function instance. Provider tokens and secrets stay server-side. OAuth identity must match the profile URL before the preview is accepted.
- Import saves the provider response and its source/provenance beside the existing influencer record. Duplicate imports match normalized platform/profile URL or provider creator ID. Existing notes, contact, rate card, niche, country, campaign IDs, and status are preserved on refresh.
- Fields that the provider does not return stay `null` in `externalProfile`; the UI displays them as unavailable. Engagement is calculated only when a complete recent-content sample and follower count exist.
- Profile data older than seven days is marked stale. Use **Refresh Profile Data** in the saved profile. Provider errors leave the last successful saved snapshot intact and offer retry/reauthorization.

## Provider setup and availability

### Official TikTok API

Set `PROFILE_PROVIDER=official`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, and `TIKTOK_REDIRECT_URI` in the backend environment. TikTok web Login Kit requires a registered HTTPS redirect URI; for local development, expose the app through an HTTPS development tunnel and register the backend callback URL. Request approval for `user.info.basic`, `user.info.profile`, `user.info.stats`, and `video.list`. TikTok requires the account owner to sign in and consent. The app checks that the account returned by TikTok matches the URL; it cannot fetch arbitrary creators from their URL alone. When `video.list` is granted, recent public video metadata and available view/like/comment/share counts are requested. TikTok tokens are never sent to the browser.

### Official Instagram API / Business Discovery

The default `INSTAGRAM_API_MODE=business-discovery` uses Meta Facebook Login and Instagram Business Discovery. Set `META_APP_ID`, `META_APP_SECRET`, `META_REDIRECT_URI`, and `META_GRAPH_API_VERSION` in the backend environment. `META_REDIRECT_URI` must point to the backend callback. The agency user signs into Meta and must have a Facebook Page linked to an Instagram Business or Creator account. The API uses that connected professional account as the caller to look up the URL username. The target creator does not need to sign in, but Meta only returns eligible **public Business/Creator** accounts; personal/private accounts cannot be fetched this way. Request `instagram_basic`, `instagram_manage_insights`, `pages_show_list`, `pages_read_engagement`, and `ads_read` as needed. Meta requires `ads_read` or `ads_management` to read the connected Instagram account when the user's Page role was granted through Business Manager; this app requests the narrower `ads_read` permission. Add the Instagram Graph API product, and obtain Meta App Review/Advanced Access when required. If a business-managed Page is missing from `/me/accounts`, set `META_PAGE_ID` in the backend environment to query the configured Page directly. Engagement rate uses only returned posts with both likes and comments available; the UI shows the number of posts in that sample and does not estimate missing metrics. Available profile and public media fields are stored; data unavailable for the target remains null. This is an official public-profile discovery route, not a promise of access to every Instagram URL.

Platforms offering broad creator search may use a commercial data provider or other approved data access. This app uses Meta's documented route and does not assume every public Instagram account is available.

To fetch only the account owner’s connected profile instead, set `INSTAGRAM_API_MODE=instagram-login` and configure `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_REDIRECT_URI`, and `INSTAGRAM_GRAPH_API_VERSION`. That mode uses Instagram Login with `instagram_business_basic` and does not query arbitrary creators.

### Third-party provider

Set `PROFILE_PROVIDER=third-party`, `CREATOR_DATA_PROVIDER_URL`, and `CREATOR_DATA_PROVIDER_TOKEN`. The API makes a server-to-server HTTPS `POST` to that configured endpoint with `{ "profileUrl": "...", "platform": "TikTok|Instagram" }` and a bearer token. The provider must be authorized for the requested data and return either `{ "profile": { ... } }` or the profile object itself using the canonical fields in `../backend/providers.js` (`username`, `displayName`, `profilePictureUrl`, `bio`, `followerCount`, `followingCount`, `contentCount`, and `recentContent`). `recentContent` items may include `id`, `url`, `caption`, `publishedAt`, `mediaType`, `views`, `likes`, `comments`, and `shares`. No paid provider is bundled; its availability, terms, and fees depend on the provider you select.

### Local mock provider

For UI development only, set `PROFILE_PROVIDER=mock`. It returns only the labeled `@samplecreator` fixture on TikTok or Instagram, with `dataSource: local-fixture`; unknown URLs return unavailable. The mock is disabled when `NODE_ENV=production`. Fixture-backed tests do not represent a real social API call.

## Storage recommendation

The Node API handles validation, OAuth, provider requests, timeouts, and rate limiting. Shared creator records and campaigns use Supabase as described above. For a multi-team production workspace, add workspace-scoped authorization and audit controls, plus consent revocation and retention/deletion workflows. Provider tokens are intentionally discarded after each authorized fetch.

## Security and limitations

- The API validates supported HTTPS profile URLs; it does not scrape social websites, bypass authentication, or handle CAPTCHAs.
- The third-party endpoint is server configuration, never user-controlled, and must use HTTPS outside development/test.
- Requests have an eight-second timeout, a small JSON body limit, and a per-IP API request limit. Provider 401/403, 404, 429, timeout, and network failures map to safe client messages without leaking response bodies or tokens.
- Official API support is implemented but is **not active until you configure valid credentials, approved scopes, a connected professional caller account, and callback URLs**. This workspace currently has no configured Meta credentials, so no real provider request has succeeded yet.
