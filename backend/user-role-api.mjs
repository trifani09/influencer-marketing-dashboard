import { configuredAppOrigin } from "./security-controls.mjs";

export function matchUserRoleRoute(path, method, { env = process.env, fetchImpl = fetch } = {}) {
  if (path !== "/api/v1/admin/user-roles") return null;
  if (!["GET", "PATCH", "POST"].includes(method)) return null;

  return async ({ user, fail, read, database }) => {
    const role = () => database("rpc/noor_role", { method: "POST", body: "{}" });
    if (await role() !== "admin") fail(403, "Admin access required.");
    const rawRole = () => database("rpc/noor_user_role", { method: "POST", body: "{}" });

    if (method === "GET") {
      return { data: await database("rpc/noor_admin_list_users", { method: "POST", body: "{}" }) };
    }

    const body = await read();
    if (method === "POST") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      const requestedRole = body.role;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320) {
        fail(422, "Masukkan alamat email yang valid.");
      }
      if (name.length > 200) fail(422, "Nama terlalu panjang.");
      if (!["creator", "admin", "superadmin"].includes(requestedRole)) fail(422, "Pilih role yang valid.");
      if (requestedRole === "superadmin" && await rawRole() !== "superadmin") {
        fail(403, "Hanya superadmin yang dapat mengundang superadmin.");
      }

      const secret = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
      const appOrigin = configuredAppOrigin(env);
      if (!secret || !env.SUPABASE_URL || !appOrigin) {
        fail(503, "Undangan belum dikonfigurasi. Admin perlu menambahkan SUPABASE_SECRET_KEY dan APP_ORIGIN pada environment Vercel.");
      }
      let inviteResponse;
      try {
        inviteResponse = await fetchImpl(new URL(`/auth/v1/invite?redirect_to=${encodeURIComponent(`${appOrigin}/`)}`, env.SUPABASE_URL), {
          method: "POST",
          headers: {
            apikey: secret,
            authorization: `Bearer ${secret}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ email, data: name ? { full_name: name } : {} }),
          redirect: "error",
          signal: AbortSignal.timeout(10000),
        });
      } catch {
        fail(502, "Layanan undangan Supabase tidak dapat dihubungi.");
      }
      const invitePayload = await inviteResponse.json().catch(() => null);
      if (!inviteResponse.ok) {
        if (inviteResponse.status === 429) fail(429, "Batas pengiriman undangan tercapai. Coba lagi nanti.");
        if (inviteResponse.status === 422 || inviteResponse.status === 409) {
          fail(409, "Email ini sudah terdaftar atau tidak dapat diundang.");
        }
        fail(502, "Supabase gagal mengirim undangan. Periksa konfigurasi Auth dan email.");
      }
      const invitedUser = invitePayload?.user ?? invitePayload;
      if (typeof invitedUser?.id !== "string" || invitedUser.email?.toLowerCase() !== email) {
        fail(502, "Supabase mengirim respons undangan yang tidak valid.");
      }
      try {
        await database("rpc/noor_admin_set_user_role", {
          method: "POST",
          body: JSON.stringify({ target: invitedUser.id, next_role: requestedRole }),
        });
      } catch {
        fail(502, "Undangan sudah terkirim, tetapi role gagal disimpan. Akun akan masuk sebagai Creator; ubah role setelah akun muncul di daftar.");
      }
      return {
        status: 201,
        data: await database("rpc/noor_admin_list_users", { method: "POST", body: "{}" }),
        meta: { invited_email: email },
      };
    }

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
