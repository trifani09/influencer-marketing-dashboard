export function matchUserRoleRoute(path, method) {
  if (path !== "/api/v1/admin/user-roles") return null;
  if (!["GET", "PATCH"].includes(method)) return null;

  return async ({ user, fail, read, database }) => {
    const role = () => database("rpc/noor_role", { method: "POST", body: "{}" });
    if (await role() !== "admin") fail(403, "Admin access required.");

    if (method === "GET") {
      return { data: await database("rpc/noor_admin_list_users", { method: "POST", body: "{}" }) };
    }

    const body = await read();
    if (typeof body.user_id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.user_id)) {
      fail(422, "Invalid user ID.");
    }
    if (!["creator", "admin", "superadmin"].includes(body.role)) fail(422, "Invalid role.");
    await database("rpc/noor_admin_set_user_role", {
      method: "POST",
      body: JSON.stringify({ target: body.user_id, next_role: body.role }),
    });
    return { data: await database("rpc/noor_admin_list_users", { method: "POST", body: "{}" }) };
  };
}
