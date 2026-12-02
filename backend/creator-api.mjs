const applicationFields = [
  "*", "campaign_application_answers(*,campaign_questions(*))",
  "campaign_application_choices(*,campaign_deliverable_options(*))",
  "campaign_application_files(*)", "campaign_application_status_history(*)",
  "campaign_application_notes(*)",
].join(",");

const profileFields = "*,creator_social_accounts(*),creator_portfolio_files(*)";
const statuses = new Set(["pending", "under_review", "approved", "rejected", "waitlisted", "withdrawn", "completed"]);

const eq = (value) => `eq."${value.replace(/[\\"]/g, "\\$&")}"`;

export function matchCreatorRoute(path, method) {
  const profile = path.match(/^\/api\/v1\/(creator\/profile|creators\/([^/]+))(\/social-accounts(?:\/([^/]+))?)?$/);
  const form = path.match(/^\/api\/v1\/campaigns\/([^/]+)\/application-form$/);
  const applications = path.match(/^\/api\/v1\/applications(?:\/([^/]+)(?:\/(withdraw|status|approve|reject|waitlist|notes|history|selection))?)?$/);
  const adminApplications = path === "/api/v1/admin/applications";
  const campaignApplicants = path.match(/^\/api\/v1\/campaigns\/([^/]+)\/(applications|applicant-statistics)$/);
  const creatorList = path === "/api/v1/creators";
  if (!profile && !form && !applications && !creatorList && !adminApplications && !campaignApplicants) return null;

  return async ({ user, url, fail, read, database }) => {
    const get = (table, filters) => database(`${table}?${new URLSearchParams(filters)}`);
    const rpc = (name, params) => database(`rpc/${name}`, { method: "POST", body: JSON.stringify(params) });
    const role = () => rpc("noor_role", {});
    const adminOnly = async () => {
      if (await role() !== "admin") fail(403, "Admin access required.");
    };
    const one = async (table, filters) => {
      const [row] = await get(table, { ...filters, limit: "1" });
      if (!row) fail(404, "Record not found.");
      return { data: row };
    };
    const uuid = (value) => {
      if (typeof value !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) {
        fail(422, "Invalid record ID.");
      }
      return value;
    };
    const pagination = () => {
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const page = Number(url.searchParams.get("page") ?? 1);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100
        || !Number.isInteger(page) || page < 1 || page > 10000) fail(422, "Invalid pagination.");
      return { limit, page };
    };
    const list = async (table, filters) => {
      const { limit, page } = pagination();
      return { data: await get(table, { ...filters, limit, offset: (page - 1) * limit }), meta: { limit, page } };
    };
    const searchApplications = async (campaign) => {
      const state = url.searchParams.get("status") || null;
      const search = url.searchParams.get("q")?.trim() || null;
      const sort = url.searchParams.get("sort") ?? "newest";
      if ((state && !statuses.has(state)) || !["oldest", "newest"].includes(sort) || search?.length > 200) {
        fail(422, "Invalid application filter.");
      }
      const { limit, page } = pagination();
      return {
        data: await rpc("noor_admin_applications", {
          campaign, state, search_term: search, oldest_first: sort === "oldest",
          page_limit: limit, page_offset: (page - 1) * limit,
        }),
        meta: { limit, page },
      };
    };

    if (method === "GET" && (adminApplications || campaignApplicants)) {
      const campaign = campaignApplicants ? decodeURIComponent(campaignApplicants[1]) : url.searchParams.get("campaign_id");
      if (campaignApplicants?.[2] === "applicant-statistics") {
        return { data: await rpc("noor_campaign_applicant_statistics", { campaign }) };
      }
      return searchApplications(campaign);
    }

    if (creatorList && method === "GET") {
      await adminOnly();
      return list("creator_profiles", { order: "user_id.asc" });
    }
    if (profile) {
      const target = profile[2] ? uuid(profile[2]) : user.id;
      if (profile[2]) await adminOnly();
      if (!profile[3]) {
        if (method === "GET") return one("creator_profiles", { user_id: eq(target), select: profileFields });
        if (method === "PATCH") return { data: await rpc("noor_save_creator", { target, changes: await read() }) };
      } else {
        const account = profile[4] ? uuid(profile[4]) : null;
        if (method === "GET" && !account) {
          return list("creator_social_accounts", { creator_user_id: eq(target), retired_at: "is.null", order: "id.asc" });
        }
        if ((method === "POST" && !account) || (["PATCH", "DELETE"].includes(method) && account)) {
          const changes = method === "DELETE" ? { retire: true } : await read();
          return { status: account ? 200 : 201, data: await rpc("noor_save_social_account", { target, account, changes }) };
        }
      }
    }
    if (form) {
      const campaign = decodeURIComponent(form[1]);
      if (method === "PUT") {
        const body = await read();
        await rpc("noor_configure_form", { campaign, questions: body.questions ?? null, options: body.options ?? null });
      }
      if (["GET", "PUT"].includes(method)) {
        return one("campaign_details", {
          campaign_id: eq(campaign), archived_at: "is.null",
          select: "campaign_id,status,currency,campaign_questions(*),campaign_deliverable_options(*)",
          "campaign_questions.order": "display_order.asc,id.asc",
          "campaign_deliverable_options.order": "deadline.asc,id.asc",
        });
      }
    }
    if (applications) {
      const target = applications[1] ? uuid(applications[1]) : null;
      const action = applications[2];
      if (method === "GET" && !action) {
        if (target) {
          const { data } = await one("campaign_applications", { id: eq(target), select: applicationFields });
          if (await role() === "admin") {
            const [creator] = await get("creator_profiles", { user_id: eq(data.creator_user_id), select: profileFields, limit: 1 });
            data.creator = creator ?? null;
          }
          return { data };
        }
        if (url.searchParams.has("q") || url.searchParams.has("sort")) {
          return searchApplications(url.searchParams.get("campaign_id"));
        }
        const campaign = url.searchParams.get("campaign_id");
        const status = url.searchParams.get("status");
        if (status && !statuses.has(status)) fail(422, "Invalid application status.");
        return list("campaign_applications", {
          order: "submitted_at.desc,id.asc",
          ...(campaign && { campaign_id: eq(campaign) }),
          ...(status && { status: eq(status) }),
        });
      }
      if (method === "GET" && action === "history") {
        const { data } = await one("campaign_applications", {
          id: eq(target), select: "id,campaign_application_status_history(*,campaign_application_notes(*))",
          "campaign_application_status_history.order": "recorded_at.asc,id.asc",
        });
        return { data: data.campaign_application_status_history };
      }
      const decisions = { approve: "approved", reject: "rejected", waitlist: "waitlisted" };
      const reviewAction = action === "status" || action === "selection" || action === "notes"
        || Object.hasOwn(decisions, action);
      if (reviewAction && (
        (["status", "selection"].includes(action) && method === "PATCH")
        || (["approve", "reject", "waitlist", "notes"].includes(action) && method === "POST")
      )) {
        const shorthand = Object.hasOwn(decisions, action);
        const body = await read(shorthand);
        const status = shorthand ? decisions[action]
          : action === "selection" ? (body.selected === true ? "approved" : "under_review")
          : action === "notes" ? null : body.status ?? null;
        if (action === "selection" && typeof body.selected !== "boolean") fail(422, "Provide selected as a boolean.");
        if (action === "notes" && (typeof body.note !== "string" || !body.note.trim())) fail(422, "Provide a note.");
        return { data: await rpc("noor_application_transition", {
          target, operation: action === "selection" && body.selected === false ? "deselect" : "review",
          next_status: status, internal_note: body.note ?? body.reason ?? null,
        }) };
      }
      if (method === "POST" && !target) {
        const body = await read();
        if (typeof body.campaign_id !== "string" || !body.campaign_id) fail(422, "Campaign ID is required.");
        return { status: 201, data: await rpc("noor_submit_application", {
          campaign: body.campaign_id,
          account: uuid(body.social_account_id),
          answers: body.answers ?? {},
          selections: body.deliverable_ids ?? [],
          attachments: body.attachments ?? [],
          rate: body.submitted_rate ?? null,
        }) };
      }
      if (method === "POST" && action === "withdraw") {
        return { data: await rpc("noor_application_transition", {
          target, operation: "withdraw", next_status: null, internal_note: null,
        }) };
      }
    }
    fail(405, "Method not allowed.");
  };
}
