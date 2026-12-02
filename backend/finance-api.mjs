const eq = (value) => `eq."${value.replace(/[\\"]/g, "\\$&")}"`;
const resources = {
  "creator-fees": { table: "campaign_fee_balances", kind: "fee" },
  expenses: {
    table: "campaign_expenses", kind: "expense",
    select: "id,campaign_id,amount::text,currency,category,description,expense_date,vendor,document_path,recorded_by,status,payment_reference,settled_at,created_at,updated_at",
  },
  payments: {
    table: "campaign_creator_payments", kind: "payment",
    select: "id,fee_id,amount::text,currency,payment_reference,payment_date,payment_method,status,document_path,recorded_by,notes,created_at,updated_at,campaign_creator_fees!inner(campaign_id,creator_user_id)",
  },
  "financial-history": { table: "campaign_financial_history" },
};

export function matchFinanceRoute(path, method) {
  const mine = path === "/api/v1/creator/finances";
  const route = path.match(/^\/api\/v1\/campaigns\/([^/]+)\/(budget|financial-summary|creator-fees|expenses|payments|financial-history)(?:\/([^/]+))?$/);
  if (!mine && !route) return null;

  return async ({ url, database, fail, read }) => {
    const rpc = (name, body) => database(`rpc/${name}`, { method: "POST", body: JSON.stringify(body) });
    if (mine && method === "GET") return { data: await rpc("noor_my_financial_records", {}) };
    if (mine) fail(405, "Method not allowed.");
    const campaign = decodeURIComponent(route[1]);
    const resource = route[2];
    const target = route[3] ?? null;
    if (target && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(target)) fail(422, "Invalid record ID.");

    if (method === "GET" && !target && ["budget", "financial-summary"].includes(resource)) {
      return { data: await rpc("noor_campaign_financial_report", { campaign }) };
    }

    const spec = resources[resource];
    const kind = resource === "budget" ? "budget" : spec?.kind;
    const isCreate = method === "POST" && !target && spec?.kind;
    const isUpdate = method === "PATCH" && ((kind === "budget" && !target) || (spec?.kind && target));
    if (isCreate || isUpdate) {
      const payload = await read();
      for (const key of ["amount", "budget"]) {
        if (Object.hasOwn(payload, key) && !(key === "budget" && payload[key] === null)
          && typeof payload[key] !== "string") fail(422, "Send monetary amounts as decimal strings.");
      }
      return {
        status: isCreate ? 201 : 200,
        data: await rpc("noor_write_finance", { campaign, kind, target, payload }),
      };
    }

    if (method === "GET" && spec && (!target || spec.kind)) {
      if (await rpc("noor_role", {}) !== "admin") fail(403, "Admin access required.");
      const page = Number(url.searchParams.get("page") ?? 1);
      const limit = Number(url.searchParams.get("limit") ?? 25);
      if (!Number.isInteger(page) || page < 1 || page > 10000
        || !Number.isInteger(limit) || limit < 1 || limit > 100) fail(422, "Invalid pagination.");
      const filters = new URLSearchParams({
        [resource === "payments" ? "campaign_creator_fees.campaign_id" : "campaign_id"]: eq(campaign),
        order: resource === "financial-history" ? "id.desc" : "created_at.desc,id.asc",
        limit: target ? 1 : limit,
        offset: target ? 0 : (page - 1) * limit,
      });
      if (spec.select) filters.set("select", spec.select);
      if (target) filters.set("id", eq(target));
      if (resource === "financial-history") {
        for (const key of ["record_type", "record_id"]) {
          const value = url.searchParams.get(key);
          if (value) filters.set(key, eq(value));
        }
      } else {
        const status = url.searchParams.get("status");
        if (status) filters.set("status", eq(status));
        const creator = url.searchParams.get("creator_user_id");
        if (creator && resource !== "expenses") {
          filters.set(resource === "payments" ? "campaign_creator_fees.creator_user_id" : "creator_user_id", eq(creator));
        }
      }
      const rows = await database(`${spec.table}?${filters}`);
      if (target && !rows.length) fail(404, "Financial record not found.");
      return target ? { data: rows[0] } : { data: rows, meta: { page, limit } };
    }
    fail(405, "Method not allowed.");
  };
}
