import assert from "node:assert/strict";
import test from "node:test";
import { createCampaignHandler } from "./campaign-api.mjs";

const env = { SUPABASE_URL: "https://supabase.example", SUPABASE_ANON_KEY: "public-key" };
const authorization = "Bearer test-token";

async function request(fetchImpl, url, options = {}) {
  const { env: overrides, ...requestOptions } = options;
  const handler = createCampaignHandler({ env: { ...env, ...overrides }, fetchImpl });
  let status;
  let body;
  let responseHeaders;
  await handler({ method: "GET", headers: {}, url, ...requestOptions }, {
    writeHead(code, headers) { status = code; responseHeaders = headers; },
    end(raw) { body = responseHeaders?.["content-type"]?.startsWith("application/json") ? JSON.parse(raw) : raw; },
  });
  return { status, body };
}

test("campaign discovery uses anonymous database access and paginates", async () => {
  const result = await request(async (url, options) => {
    assert.equal(url.pathname, "/rest/v1/campaign_details");
    assert.equal(url.searchParams.get("offset"), "10");
    assert.equal(url.searchParams.get("archived_at"), "is.null");
    assert.equal(options.headers.authorization, undefined);
    return Response.json([{ campaign_id: "existing-campaign" }]);
  }, "/api/v1/campaigns?page=2&limit=10");
  assert.deepEqual(result, {
    status: 200,
    body: { data: [{ campaign_id: "existing-campaign" }], meta: { page: 2, limit: 10 } },
  });
});

test("rejects invalid Supabase sessions before calling a write RPC", async () => {
  const result = await request(async (url) => {
    assert.equal(url.pathname, "/auth/v1/user");
    return Response.json({}, { status: 401 });
  }, "/api/v1/campaigns", { method: "POST", headers: { authorization }, body: {} });
  assert.equal(result.status, 401);
});

test("campaign writes send the verified user's token to the role-checked RPC", async () => {
  const result = await request(async (url, options) => {
    assert.equal(options.headers.authorization, authorization);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator-user" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_write_campaign");
    assert.deepEqual(JSON.parse(options.body), { target_id: "test", action: "archive", payload: {} });
    return Response.json({ code: "42501" }, { status: 403 });
  }, "/api/v1/campaigns/test", { method: "DELETE", headers: { authorization } });
  assert.equal(result.status, 403);
});

test("dashboard requires authentication and exposes the database response", async () => {
  const path = "/api/v1/dashboard/summary";
  const anonymous = await request(async () => assert.fail("Unexpected database request"), path);
  assert.equal(anonymous.status, 401);

  const summary = { total_campaigns: 2, budget_by_currency: [{ currency: "USD", spent: "25.00" }] };
  const result = await request(async (url, options) => {
    assert.equal(options.headers.authorization, authorization);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin-user" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_dashboard_summary");
    return Response.json(summary);
  }, path, { headers: { authorization } });
  assert.deepEqual(result, { status: 200, body: { data: summary } });
});

test("creator profile writes derive ownership from the verified Supabase identity", async () => {
  const owner = "10000000-0000-4000-8000-000000000002";
  const result = await request(async (url, options) => {
    assert.equal(options.headers.authorization, authorization);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: owner });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_save_creator");
    assert.equal(JSON.parse(options.body).target, owner);
    return Response.json({ user_id: owner, full_name: "Creator" });
  }, "/api/v1/creator/profile", {
    method: "PATCH", headers: { authorization }, body: { full_name: "Creator", user_id: "forged" },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.user_id, owner);
});

test("form configuration handles an empty RPC response before retrieving the form", async () => {
  const result = await request(async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    if (url.pathname === "/rest/v1/rpc/noor_configure_form") return new Response(null, { status: 204 });
    assert.equal(url.pathname, "/rest/v1/campaign_details");
    assert.equal(url.searchParams.get("campaign_id"), 'eq."test"');
    return Response.json([{ campaign_id: "test", campaign_questions: [] }]);
  }, "/api/v1/campaigns/test/application-form", {
    method: "PUT", headers: { authorization }, body: { questions: [], options: [] },
  });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.campaign_questions, []);
});

test("application submission forwards only supported fields and uses database authorization", async () => {
  const account = "20000000-0000-4000-8000-000000000001";
  const result = await request(async (url, options) => {
    assert.equal(options.headers.authorization, authorization);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_submit_application");
    assert.deepEqual(JSON.parse(options.body), {
      campaign: "test", account, answers: {}, selections: [], attachments: [], rate: null,
    });
    return Response.json({ status: "pending" });
  }, "/api/v1/applications", {
    method: "POST", headers: { authorization },
    body: { campaign_id: "test", social_account_id: account, status: "approved", creator_user_id: "forged" },
  });
  assert.equal(result.status, 201);
  assert.equal(result.body.data.status, "pending");
});

test("admin campaign applications support search, status, sort and pagination", async () => {
  const result = await request(async (url, options) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_admin_applications");
    assert.deepEqual(JSON.parse(options.body), {
      campaign: "spring", state: "waitlisted", search_term: "@creator", oldest_first: true,
      page_limit: 10, page_offset: 10,
    });
    return Response.json([{ id: "result", status: "waitlisted" }]);
  }, "/api/v1/campaigns/spring/applications?status=waitlisted&q=%40creator&sort=oldest&page=2&limit=10",
  { headers: { authorization } });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.meta, { limit: 10, page: 2 });
  assert.equal(result.body.data[0].status, "waitlisted");
});

test("admin application detail includes the creator profile and accounts", async () => {
  const id = "20000000-0000-4000-8000-000000000001";
  const result = await request(async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    if (url.pathname === "/rest/v1/rpc/noor_role") return Response.json("admin");
    if (url.pathname === "/rest/v1/campaign_applications") {
      assert.match(url.searchParams.get("select"), /campaign_application_answers/);
      return Response.json([{ id, creator_user_id: "creator", status: "pending" }]);
    }
    assert.equal(url.pathname, "/rest/v1/creator_profiles");
    assert.match(url.searchParams.get("select"), /creator_social_accounts/);
    return Response.json([{ user_id: "creator", full_name: "Ayu" }]);
  }, `/api/v1/applications/${id}`, { headers: { authorization } });
  assert.equal(result.status, 200);
  assert.equal(result.body.data.creator.full_name, "Ayu");
});

test("approval without a body and selection reversal share the guarded transition", async () => {
  const id = "20000000-0000-4000-8000-000000000001";
  const exercise = (operation, next_status, reason) => async (url, options) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_application_transition");
    assert.deepEqual(JSON.parse(options.body), { target: id, operation, next_status, internal_note: reason });
    return Response.json({ id, status: next_status });
  };
  const approve = await request(exercise("review", "approved", null), `/api/v1/applications/${id}/approve`, {
    method: "POST", headers: { authorization }, body: "",
  });
  assert.equal(approve.body.data.status, "approved");
  const reverse = await request(exercise("deselect", "under_review", "Availability changed"), `/api/v1/applications/${id}/selection`, {
    method: "PATCH", headers: { authorization }, body: { selected: false, reason: "Availability changed" },
  });
  assert.equal(reverse.body.data.status, "under_review");
});

test("deliverable submission uses the verified session and returns the new version", async () => {
  const id = "20000000-0000-4000-8000-000000000001";
  const payload = { content_url: "https://example.com/revision", caption: "Revised caption" };
  const result = await request(async (url, options) => {
    assert.equal(options.headers.authorization, authorization);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_submit_content");
    assert.deepEqual(JSON.parse(options.body), { target: id, payload });
    return Response.json({ version: 2, status: "submitted" });
  }, `/api/v1/deliverables/${id}/submissions`, { method: "POST", headers: { authorization }, body: payload });
  assert.equal(result.status, 201);
  assert.equal(result.body.data.version, 2);
});

test("creators cannot access the admin submission review queue", async () => {
  const result = await request(async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_role");
    return Response.json("creator");
  }, "/api/v1/submissions", { headers: { authorization } });
  assert.equal(result.status, 403);
});

test("assignment deadline filters use the RLS-backed progress view", async () => {
  const id = "20000000-0000-4000-8000-000000000001";
  const result = await request(async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/campaign_deliverable_progress");
    assert.equal(url.searchParams.get("assignment_id"), `eq."${id}"`);
    assert.equal(url.searchParams.get("overdue"), "is.true");
    return Response.json([{ status: "pending", overdue: true }]);
  }, `/api/v1/assignments/${id}/deliverables?deadline=overdue`, { headers: { authorization } });
  assert.equal(result.status, 200);
  assert.equal(result.body.data[0].overdue, true);
});

test("budget API forwards exact decimal strings and rejects numeric JSON amounts", async () => {
  const path = "/api/v1/campaigns/spring/budget";
  const fetchImpl = async (url, options) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_write_finance");
    assert.deepEqual(JSON.parse(options.body), {
      campaign: "spring", kind: "budget", target: null, payload: { budget: "12345678901234.56" },
    });
    return Response.json({ budget: "12345678901234.56" });
  };
  const send = (budget) => request(fetchImpl, path, { method: "PATCH", headers: { authorization }, body: { budget } });
  assert.equal((await send("12345678901234.56")).body.data.budget, "12345678901234.56");
  assert.equal((await send(100.01)).status, 422);
});

test("creator finance API only invokes the identity-scoped database function", async () => {
  const result = await request(async (url, options) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_my_financial_records");
    assert.equal(options.headers.authorization, authorization);
    assert.deepEqual(JSON.parse(options.body), {});
    return Response.json([{ payment_status: "partially_paid", outstanding: "19.00" }]);
  }, "/api/v1/creator/finances?creator_user_id=forged", { headers: { authorization } });
  assert.equal(result.body.data[0].outstanding, "19.00");
});

test("notification unread count uses the verified identity and ignores requested owner", async () => {
  const result = await request(async (url, options) => {
    assert.equal(options.headers.authorization, authorization);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_notification_inbox");
    assert.deepEqual(JSON.parse(options.body), { action: "count", target: null });
    return Response.json({ unread: 3 });
  }, "/api/v1/notifications/unread-count?user_id=other", { headers: { authorization } });
  assert.deepEqual(result, { status: 200, body: { data: { unread: 3 } } });
});

test("notification preferences default to in-app enabled and sparse category overrides", async () => {
  const result = await request(async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/notification_preferences");
    return Response.json([]);
  }, "/api/v1/notification-preferences", { headers: { authorization } });
  assert.deepEqual(result.body.data, { categories: {}, in_app: true, updated_at: null });
});

test("creators cannot list administrative notification events", async () => {
  const result = await request(async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "creator" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_role");
    return Response.json("creator");
  }, "/api/v1/admin/notification-events?state=failed", { headers: { authorization } });
  assert.equal(result.status, 403);
});

test("analytics forwards validated Jakarta date boundaries", async () => {
  const owner = "10000000-0000-4000-8000-000000000002";
  const result = await request(async (url, options) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: owner });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_analytics_report");
    const payload = JSON.parse(options.body);
    assert.equal(payload.creator, owner);
    assert.equal(payload.filters.from_at, "2026-12-01T00:00:00+07:00");
    assert.equal(payload.filters.to_at, "2026-12-02T00:00:00+07:00");
    return Response.json({ applications: { total: 2 } });
  }, "/api/v1/creator/analytics?from=2026-12-01&to=2026-12-02", { headers: { authorization } });
  assert.equal(result.status, 200);
  assert.equal(result.body.meta.timezone, "Asia/Jakarta");
});

test("CSV and Excel exports use the authorized report RPC and escape unsafe data", async () => {
  const fetchImpl = async (url) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_analytics_report");
    return Response.json({ creator: { full_name: '=1+1 & <tag> "value"' } });
  };
  const path = "/api/v1/reports/platform/export";
  const csv = await request(fetchImpl, path, { headers: { authorization } });
  assert.match(csv.body, /"creator.full_name","'=1\+1 & <tag> ""value"""/);
  const excel = await request(fetchImpl, path + "?format=excel", { headers: { authorization } });
  assert.match(excel.body, /ss:Type="String">=1\+1 &amp; &lt;tag&gt;/);
  const forbidden = await request(async (url) => url.pathname === "/auth/v1/user"
    ? Response.json({ id: "creator" }) : Response.json({ code: "42501" }, { status: 403 }),
  path, { headers: { authorization } });
  assert.equal(forbidden.status, 403);
});

test("rate-limited report requests stop before querying analytics", async () => {
  const result = await request(async (url, options) => {
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin" });
    assert.equal(url.pathname, "/rest/v1/rpc/noor_api_rate_limit");
    assert.deepEqual(JSON.parse(options.body), { bucket_name: "report" });
    return Response.json(false);
  }, "/api/v1/dashboard/analytics", { env: { API_RATE_LIMIT_ENABLED: "true" }, headers: { authorization } });
  assert.equal(result.status, 429);
});

test("versioned CORS preflight validates origin without requiring authentication", async () => {
  const send = (origin) => request(async () => assert.fail("Unexpected authentication request"),
    "/api/v1/campaigns", { method: "OPTIONS", headers: { origin }, env: { APP_ORIGIN: "https://app.example" } });
  assert.equal((await send("https://app.example")).status, 204);
  assert.equal((await send("https://other.example")).status, 403);
});
