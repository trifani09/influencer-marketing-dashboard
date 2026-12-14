# Backend API (`backend`)

See [Backend finalization and staging handoff](FINALIZATION.md) for the platform API inventory, security settings, and deployment checklist.

This folder contains the independent Node.js API for social profile imports. It uses Node's built-in HTTP server and has no external runtime dependencies.

## Run locally from the frontend folder

1. Copy `backend/.env.example` to `backend/.env` and add API credentials there.
2. Run `npm run dev:api` from either `frontend/` or `backend/`. The API listens on `http://localhost:3001`.
3. The Vite app proxies `/api` calls to this local API.

For compatibility with the earlier setup, local startup also reads `frontend/.env`; values in `backend/.env` take precedence. New backend credentials should go in `backend/.env`.

Set `SUPABASE_URL` and `SUPABASE_ANON_KEY` in the backend environment. The API checks each profile-import access token with Supabase Auth before handling the request. Do not use or expose a service-role key for this flow.

You can also run `npm run dev` from `backend/`. Run backend tests with `npm test` from `backend/` or `npm test` from `frontend/`.

## Deploy frontend and API together on Vercel

The repository root contains `vercel.json` and `api/[...path].js`. Together they build the Vite frontend from `frontend/` and expose the API as Vercel Functions on the same origin. This avoids needing a separate long-running backend service. Vercel Hobby has usage limits; check the current plan limits before relying on it for production traffic.

1. In Vercel Project Settings, set **Root Directory** to the repository root (not `frontend` or `backend`).
2. Keep the build settings from the root `vercel.json`: install `npm --prefix frontend install`, build `npm --prefix frontend run build`, output `frontend/dist`.
3. Add environment variables in Vercel. The frontend needs `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. The API needs `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `APP_ORIGIN` set to the exact deployed frontend origin.

To invite accounts from Admin → Users & roles, also set `SUPABASE_SECRET_KEY` in the Vercel server environment. The legacy `SUPABASE_SERVICE_ROLE_KEY` name is accepted too. Keep this key server-side only; never use a `VITE_` prefix or expose it in the browser. Add the dashboard origin to Supabase Auth's allowed redirect URLs so invite links can return to the dashboard.
4. For TikTok, add `PROFILE_PROVIDER=official`, `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, and `TIKTOK_REDIRECT_URI`. The redirect URI must be `https://<your-vercel-domain>/api/oauth/tiktok/callback` and match the URI registered in TikTok Developer.
5. Add Meta credentials similarly if using Instagram Business Discovery. Keep all client secrets in Vercel environment variables; never expose them as `VITE_` variables or commit them.
6. Redeploy after changing Root Directory or environment variables. Set `VITE_API_URL` only when the API is hosted on a different origin; with this same-origin setup leave it empty.

The Vercel function uses signed, short-lived OAuth state so the callback can be handled by a different serverless instance. Local development continues to use the in-memory state map. For a separate long-running backend, use `npm start` from the `backend` directory and configure `APP_ORIGIN`, `API_ORIGIN`, and frontend `VITE_API_URL` for the separate origins.
