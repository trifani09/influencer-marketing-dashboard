import { authenticateRequest } from "./auth.js";
import { randomUUID } from "node:crypto";
import { checkRateLimit, configuredAppOrigin } from "./security-controls.mjs";
import { matchCreatorRoute } from "./creator-api.mjs";
import { matchExecutionRoute } from "./execution-api.mjs";
import { matchFinanceRoute } from "./finance-api.mjs";
import { matchNotificationRoute } from "./notification-api.mjs";
import { matchAnalyticsRoute } from "./analytics-api.mjs";
import { matchUserRoleRoute } from "./user-role-api.mjs";

const actions = new Set(["publish", "pause", "close", "start", "complete", "cancel", "archive"]);
const fields = new Set([
  "name", "brand", "objective", "description", "category", "cover_url", "brief",
  "terms", "budget", "currency", "registration_start", "registration_deadline",
  "starts_at", "ends_at", "max_creators", "platforms", "requirements",
]);

function respond(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify(body));
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function readObject(req, optional = false) {
  let body = req.body;
  if (body === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 32_768) fail(413, "Request body is too large.");
      chunks.push(chunk);
    }
    body = Buffer.concat(chunks);
  }
  const raw = Buffer.isBuffer(body) || typeof body === "string"
    ? body.toString()
    : JSON.stringify(body);
  if (optional && !raw?.trim()) return {};
  if (Buffer.byteLength(raw ?? "") > 32_768) fail(413, "Request body is too large.");
  try {
    body = JSON.parse(raw);
  } catch {
    fail(422, "Send a JSON object.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) fail(422, "Send a JSON object.");
  return body;
}

async function readPayload(req) {
  const body = await readObject(req);
  if (Object.keys(body).some((key) => !fields.has(key))) {
    fail(422, "Send a JSON object containing only supported campaign fields.");
  }
  for (const key of ["name", "brand", "objective"]) {
    if (req.method === "POST" || Object.hasOwn(body, key)) {
      if (typeof body[key] !== "string" || !body[key].trim() || body[key].trim().length > 200) {
        fail(422, `Provide a valid ${key}.`);
      }
      body[key] = body[key].trim();
    }
  }
  return body;
}

export function createCampaignHandler({ env = process.env, fetchImpl = fetch } = {}) {
  async function database(path, token, options = {}) {
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) fail(503, "Supabase is not configured.");
    const response = await fetchImpl(new URL(`/rest/v1/${path}`, env.SUPABASE_URL), {
      ...options,
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        ...(token && { authorization: token }),
        "content-type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(8000),
    });
    const body = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      if ([401, 403, 404, 409, 422].includes(response.status)) {
        fail(response.status, {
          401: "Sign in again.",
          403: "Access denied.",
          404: "Campaign or database endpoint not found.",
          409: "Invalid transition or conflicting record.",
          422: "Invalid request data.",
        }[response.status]);
      }
      if (response.status === 400 && body?.code === "22P02") fail(422, "Invalid request field type.");
      if (response.status === 400 && /^(22|23)/.test(body?.code ?? "")) {
        fail(422, "One or more fields violate a data constraint.");
      }
      fail(502, "Campaign database request failed.");
    }
    return body;
  }

  return async (req, res) => {
    const requestId = randomUUID();
    const origin = req.headers.origin;
    res.setHeader?.("x-request-id", requestId);
    if (origin) res.setHeader?.("vary", "Origin");
    if (origin && origin === configuredAppOrigin(env)) {
      res.setHeader?.("access-control-allow-origin", origin);
      res.setHeader?.("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader?.("access-control-allow-headers", "authorization, content-type");
      res.setHeader?.("access-control-expose-headers", "x-request-id, retry-after, content-disposition");
    }
    try {
      if (req.method === "OPTIONS") {
        if (origin && origin !== configuredAppOrigin(env)) fail(403, "Origin not allowed.");
        res.writeHead(204);
        return res.end();
      }
      const url = new URL(req.url, "http://localhost");
      const route = url.pathname.match(/^\/api\/v1\/campaigns(?:\/([^/]+)(?:\/([a-z]+))?)?$/);
      const me = url.pathname === "/api/v1/auth/me" && req.method === "GET";
      const dashboard = url.pathname === "/api/v1/dashboard/summary" && req.method === "GET";
      const creatorRoute = matchAnalyticsRoute(url.pathname, req.method)
        ?? matchUserRoleRoute(url.pathname, req.method, { env, fetchImpl })
        ?? matchNotificationRoute(url.pathname, req.method) ?? matchFinanceRoute(url.pathname, req.method)
        ?? matchExecutionRoute(url.pathname, req.method) ?? matchCreatorRoute(url.pathname, req.method);
      if (!route && !me && !dashboard && !creatorRoute) fail(404, "Route not found.");
      const token = req.headers.authorization;
      const user = token || me || dashboard || creatorRoute || req.method !== "GET"
        ? await authenticateRequest(req, env, fetchImpl)
        : null;
      const report = /\/(?:dashboard|reports|analytics)(?:\/|$)/.test(url.pathname);
      if (user && (report || req.method !== "GET")) {
        let allowed;
        try {
          allowed = await checkRateLimit(env, fetchImpl, token, req.method === "GET" ? "report" : "write");
        } catch {
          fail(503, "Request limits are temporarily unavailable.");
        }
        if (!allowed) {
          res.setHeader?.("retry-after", "60");
          fail(429, "Too many requests. Try again shortly.");
        }
      }
      if (creatorRoute) {
        const result = await creatorRoute({
          user, url, fail, read: (optional) => readObject(req, optional),
          database: (path, options) => database(path, token, options),
        });
        if (result.download) {
          res.writeHead(200, {
            "content-type": `${result.download.contentType}; charset=utf-8`,
            "content-disposition": `attachment; filename="${result.download.filename}"`,
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          });
          return res.end(result.download.body);
        }
        return respond(res, result.status ?? 200, { data: result.data, ...(result.meta && { meta: result.meta }) });
      }
      if (me) {
        const role = await database("rpc/noor_role", token, { method: "POST", body: "{}" });
        const userRole = await database("rpc/noor_user_role", token, { method: "POST", body: "{}" });
        return respond(res, 200, { data: { id: user.id, email: user.email, role, user_role: userRole } });
      }
      if (dashboard) {
        const data = await database("rpc/noor_dashboard_summary", token, { method: "POST", body: "{}" });
        return respond(res, 200, { data });
      }
      const id = route[1] && decodeURIComponent(route[1]);
      const action = route[2];
      if (req.method === "GET" && !action) {
        const page = Number(url.searchParams.get("page") ?? 1);
        const limit = Number(url.searchParams.get("limit") ?? 25);
        if (!Number.isSafeInteger(page) || page < 1 || page > 10000
          || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
          fail(422, "Invalid pagination.");
        }
        const query = new URLSearchParams({ archived_at: "is.null", order: "updated_at.desc,campaign_id.asc" });
        if (id) query.set("campaign_id", `eq."${id.replace(/[\\"]/g, "\\$&")}"`);
        else {
          query.set("limit", String(limit));
          query.set("offset", String((page - 1) * limit));
        }
        const rows = await database(`campaign_details?${query}`, token);
        if (id && !rows.length) fail(404, "Campaign not found.");
        return respond(res, 200, id ? { data: rows[0] } : { data: rows, meta: { page, limit } });
      }
      let operation;
      if (!id && req.method === "POST") operation = "create";
      if (id && !action && req.method === "PATCH") operation = "update";
      if (id && !action && req.method === "DELETE") operation = "archive";
      if (id && actions.has(action) && req.method === "POST") operation = action;
      if (!operation) fail(405, "Method not allowed.");
      const payload = ["create", "update"].includes(operation) ? await readPayload(req) : {};
      const data = await database("rpc/noor_write_campaign", token, {
        method: "POST",
        body: JSON.stringify({ target_id: id ?? null, action: operation, payload }),
      });
      return respond(res, operation === "create" ? 201 : 200, { data });
    } catch (error) {
      const status = error instanceof URIError ? 400 : error.status ?? 502;
      if (status >= 500) console.error(JSON.stringify({ component: "versioned-api", requestId, status }));
      return respond(res, status, {
        error: {
          code: error.code ?? `HTTP_${status}`,
          message: error instanceof URIError ? "Invalid campaign ID."
            : error.status ? error.message : "Campaign service unavailable.",
        },
      });
    }
  };
}

export default createCampaignHandler();
