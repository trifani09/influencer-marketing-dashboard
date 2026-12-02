const submissions = "*,campaign_submission_files(*),campaign_submission_reviews(*)";
const eq = (value) => `eq."${value.replace(/[\\"]/g, "\\$&")}"`;

export function matchExecutionRoute(path, method) {
  const assignment = path.match(/^\/api\/v1\/assignments(?:\/([^/]+)(?:\/(progress|deliverables))?)?$/);
  const campaign = path.match(/^\/api\/v1\/campaigns\/([^/]+)\/(assignments|deliverables)$/);
  const deliverable = path.match(/^\/api\/v1\/deliverables\/([^/]+)(\/submissions)?$/);
  const submission = path.match(/^\/api\/v1\/submissions(?:\/([^/]+)(?:\/(review|reviews))?)?$/);
  if (!assignment && !campaign && !deliverable && !submission) return null;

  return async ({ url, database, read, fail }) => {
    const uuid = (id) => {
      if (typeof id !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
        fail(422, "Invalid record ID.");
      }
      return id;
    };
    const get = (table, params) => database(`${table}?${new URLSearchParams(params)}`);
    const rpc = async (name, params, status = 200) => ({
      data: await database(`rpc/${name}`, { method: "POST", body: JSON.stringify(params) }),
      status,
    });
    const one = async (table, params) => {
      const [row] = await get(table, { ...params, limit: 1 });
      if (!row) fail(404, "Record not found.");
      return { data: row };
    };
    const list = async (table, params) => {
      const limit = Number(url.searchParams.get("limit") ?? 25);
      const page = Number(url.searchParams.get("page") ?? 1);
      if (!Number.isInteger(page) || page < 1 || page > 10000
        || !Number.isInteger(limit) || limit < 1 || limit > 100) fail(422, "Invalid pagination.");
      return {
        data: await get(table, { ...params, limit, offset: (page - 1) * limit }),
        meta: { limit, page },
      };
    };
    const deliverableList = (filters) => {
      const deadline = url.searchParams.get("deadline");
      const status = url.searchParams.get("status");
      if (deadline !== null && !["overdue", "upcoming"].includes(deadline)) fail(422, "Invalid deadline filter.");
      if (status !== null && !["pending", "submitted", "revision_requested", "approved", "rejected"].includes(status)) {
        fail(422, "Invalid deliverable status.");
      }
      return list("campaign_deliverable_progress", {
        ...filters, order: "due_at.asc,id.asc", ...(deadline && { [deadline]: "is.true" }),
        ...(status && { status: eq(status) }),
      });
    };
    const assignmentList = (filters = {}) => {
      const status = url.searchParams.get("status");
      if (status !== null && !["not_started", "in_progress", "content_submitted", "revision_requested",
        "approved", "completed", "cancelled"].includes(status)) fail(422, "Invalid assignment status.");
      return list("campaign_assignments", { ...filters, order: "assigned_at.desc,id.asc", ...(status && { status: eq(status) }) });
    };

    if (campaign && method === "GET") {
      const filters = { campaign_id: eq(decodeURIComponent(campaign[1])) };
      return campaign[2] === "deliverables" ? deliverableList(filters)
        : assignmentList(filters);
    }
    if (assignment) {
      const target = assignment[1] ? uuid(assignment[1]) : null;
      if (!target && method === "GET") return assignmentList();
      if (!target && method === "POST") {
        const changes = await read();
        return rpc("noor_save_assignment", { target, application: uuid(changes.application_id), changes }, 201);
      }
      if (target && !assignment[2] && method === "GET") return one("campaign_assignments", {
        id: eq(target), select: "*,campaign_assignment_notes(*)",
      });
      if (target && !assignment[2] && method === "PATCH") {
        return rpc("noor_save_assignment", { target, application: null, changes: await read() });
      }
      if (assignment[2] === "progress" && method === "GET") {
        return one("campaign_assignment_progress", { assignment_id: eq(target) });
      }
      if (assignment[2] === "deliverables") {
        if (method === "GET") return deliverableList({ assignment_id: eq(target) });
        if (method === "POST") return rpc("noor_save_execution_deliverable", {
          assignment: target, target: null, changes: await read(),
        }, 201);
      }
    }
    if (deliverable) {
      const target = uuid(deliverable[1]);
      if (!deliverable[2] && method === "GET") return one("campaign_deliverable_progress", { id: eq(target) });
      if (!deliverable[2] && method === "PATCH") return rpc("noor_save_execution_deliverable", {
        assignment: null, target, changes: await read(),
      });
      if (deliverable[2] && method === "GET") return list("campaign_content_submissions", {
        deliverable_id: eq(target), select: submissions, order: "version.desc",
      });
      if (deliverable[2] && method === "POST") return rpc("noor_submit_content", { target, payload: await read() }, 201);
    }
    if (submission) {
      const target = submission[1] ? uuid(submission[1]) : null;
      if (!target && method === "GET") {
        const { data: role } = await rpc("noor_role", {});
        if (role !== "admin") fail(403, "Admin access required.");
        return list("campaign_content_submissions", {
          select: `${submissions},campaign_execution_deliverables!inner(campaign_assignments!inner(status))`,
          status: "eq.submitted",
          "campaign_execution_deliverables.campaign_assignments.status": "not.in.(cancelled,completed)",
          order: "submitted_at.asc,id.asc",
        });
      }
      if (target && !submission[2] && method === "GET") {
        return one("campaign_content_submissions", { id: eq(target), select: submissions });
      }
      if (submission[2] === "reviews" && method === "GET") {
        return list("campaign_submission_reviews", { submission_id: eq(target), order: "reviewed_at.asc,id.asc" });
      }
      if (submission[2] === "review" && method === "POST") {
        const body = await read();
        if (!["approved", "revision_requested", "rejected"].includes(body.decision)) fail(422, "Invalid review decision.");
        return rpc("noor_review_content", { target, outcome: body.decision, remarks: body.feedback ?? null }, 201);
      }
    }
    fail(405, "Method not allowed.");
  };
}
