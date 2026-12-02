const eq = (value) => `eq."${value.replace(/[\\"]/g, "\\$&")}"`;

export function matchNotificationRoute(path, method) {
  const inbox = path.match(/^\/api\/v1\/notifications(?:\/([^/]+)(\/read)?)?$/);
  const admin = path.match(/^\/api\/v1\/admin\/(activity|notification-events)(?:\/([^/]+)(\/retry)?)?$/);
  const preferences = path === "/api/v1/notification-preferences";
  if (!inbox && !admin && !preferences) return null;

  return async ({ url, database, read, fail }) => {
    const rpc = async (name, body) => ({
      data: await database(`rpc/${name}`, { method: "POST", body: JSON.stringify(body) }),
    });
    const get = (table, filters) => database(`${table}?${new URLSearchParams(filters)}`);
    const uuid = (value) => {
      if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) fail(422, "Invalid record ID.");
      return value;
    };
    const list = async (table, filters) => {
      const page = Number(url.searchParams.get("page") ?? 1);
      const limit = Number(url.searchParams.get("limit") ?? 25);
      if (!Number.isInteger(page) || page < 1 || page > 10000
        || !Number.isInteger(limit) || limit < 1 || limit > 100) fail(422, "Invalid pagination.");
      return {
        data: await get(table, { ...filters, limit, offset: (page - 1) * limit }),
        meta: { page, limit },
      };
    };

    if (preferences) {
      if (method === "GET") {
        const [stored] = await get("notification_preferences", { select: "categories,in_app,updated_at", limit: 1 });
        return { data: stored ?? { categories: {}, in_app: true, updated_at: null } };
      }
      if (method === "PATCH") return rpc("noor_save_notification_preferences", { changes: await read() });
    }
    if (inbox) {
      const target = inbox[1];
      if (!target && method === "GET") {
        const filter = url.searchParams.get("filter") ?? "inbox";
        const type = url.searchParams.get("type");
        if (!["inbox", "unread", "archived"].includes(filter)) fail(422, "Invalid notification filter.");
        return list("user_notifications", {
          archived_at: filter === "archived" ? "not.is.null" : "is.null",
          order: "created_at.desc,id.desc",
          ...(filter === "unread" && { read_at: "is.null" }),
          ...(type && { type: eq(type) }),
        });
      }
      if (target === "unread-count" && !inbox[2] && method === "GET") {
        return rpc("noor_notification_inbox", { action: "count", target: null });
      }
      if (target === "read-all" && !inbox[2] && method === "PATCH") {
        return rpc("noor_notification_inbox", { action: "read_all", target: null });
      }
      if (target && !inbox[2] && method === "GET") {
        const [data] = await get("user_notifications", { id: eq(uuid(target)), limit: 1 });
        if (!data) fail(404, "Notification not found.");
        return { data };
      }
      if (target && ((inbox[2] && method === "PATCH") || (!inbox[2] && method === "DELETE"))) {
        return rpc("noor_notification_inbox", { action: inbox[2] ? "read" : "archive", target: uuid(target) });
      }
    }
    if (admin) {
      if (!admin[2] && method === "GET") {
        if ((await rpc("noor_role", {})).data !== "admin") fail(403, "Admin access required.");
        const filters = { order: "created_at.desc,id.desc" };
        const keys = admin[1] === "activity" ? ["action", "campaign_id", "entity_type", "entity_id"] : ["state", "event_type"];
        for (const key of keys) {
          const value = url.searchParams.get(key);
          if (value) filters[key] = eq(value);
        }
        return list(admin[1] === "activity" ? "platform_activity" : "notification_events", filters);
      }
      if (admin[1] === "notification-events" && method === "POST") {
        if (admin[2] === "process" && !admin[3]) {
          const body = await read(true);
          return rpc("noor_admin_notification_delivery", { operation: "process", target: null, batch_size: body.batch_size ?? null });
        }
        if (admin[3]) return rpc("noor_admin_notification_delivery", { operation: "retry", target: uuid(admin[2]), batch_size: null });
      }
    }
    fail(405, "Method not allowed.");
  };
}
