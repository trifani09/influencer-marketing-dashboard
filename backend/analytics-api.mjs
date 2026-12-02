const isoDay = (value) => value.toISOString().slice(0, 10);
const addDays = (date, days) => new Date(date.getTime() + days * 86400000);
const lists = {
  campaign_status: ["draft", "registration_open", "registration_closed", "in_progress", "completed", "cancelled"],
  application_status: ["pending", "under_review", "approved", "rejected", "waitlisted", "withdrawn", "completed"],
  deliverable_status: ["pending", "submitted", "revision_requested", "approved", "rejected"],
};

function range(params, fail, trends, now = new Date()) {
  const mode = params.get("range") ?? (params.has("from") || params.has("to") ? "custom" : trends ? "last30" : null);
  if (!mode) return {};
  const today = new Date(isoDay(new Date(now.getTime() + 7 * 3600000)));
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();
  const monthStart = (offset) => new Date(Date.UTC(year, month + offset, 1));
  const tomorrow = addDays(today, 1);
  const dates = {
    today: [today, tomorrow],
    last7: [addDays(today, -6), tomorrow],
    last30: [addDays(today, -29), tomorrow],
    last90: [addDays(today, -89), tomorrow],
    this_month: [monthStart(0), tomorrow],
    last_month: [monthStart(-1), monthStart(0)],
    this_year: [new Date(Date.UTC(year, 0, 1)), tomorrow],
  };
  const parseDay = (value) => {
    const parsed = new Date(value ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? "") || !Number.isFinite(parsed.getTime()) || isoDay(parsed) !== value) {
      fail(422, "Use valid YYYY-MM-DD dates.");
    }
    return parsed;
  };
  const pair = mode === "custom" ? [parseDay(params.get("from")), parseDay(params.get("to"))]
    : Object.hasOwn(dates, mode) ? dates[mode] : null;
  if (!pair || pair[1] <= pair[0] || pair[1] - pair[0] > 366 * 86400000) fail(422, "Invalid date range.");
  return { from: isoDay(pair[0]), to: isoDay(pair[1]) };
}

function reportRows(data) {
  const rows = [["metric", "value"]];
  const visit = (value, path) => {
    if (value !== null && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) visit(entry, path ? `${path}.${key}` : key);
    } else {
      rows.push([path, value ?? ""]);
    }
  };
  visit(data, "");
  return rows;
}

export function reportCsv(data) {
  const cell = (value) => {
    let text = String(value);
    if (/^(?:\s*[=+\-@]|[\t\r\n])/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return reportRows(data).map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export function reportExcelXml(data) {
  const escape = (value) => String(value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const rows = reportRows(data).map((row) => "<Row>" + row.map((cell) =>
    `<Cell><Data ss:Type="String">${escape(cell)}</Data></Cell>`).join("") + "</Row>").join("");
  return '<?xml version="1.0" encoding="UTF-8"?>\n<?mso-application progid="Excel.Sheet"?>\n'
    + '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">'
    + `<Worksheet ss:Name="Report"><Table>${rows}</Table></Worksheet></Workbook>`;
}

export function matchAnalyticsRoute(path, method) {
  const dashboard = path.match(/^\/api\/v1\/dashboard\/(analytics|campaigns|creators|applications|deliverables|financial|trends)$/);
  const campaignRoute = path.match(/^\/api\/v1\/campaigns\/([^/]+)\/analytics(?:\/(trends|funnel|deliverables))?$/);
  const creatorRoute = path.match(/^\/api\/v1\/(?:creators\/([^/]+)|creator)\/analytics(?:\/(campaigns|deliverables))?$/);
  const report = path.match(/^\/api\/v1\/reports\/(?:(platform|financial)|(?:campaigns\/([^/]+))|(?:creators\/([^/]+)))(\/export)?$/);
  if (!dashboard && !campaignRoute && !creatorRoute && !report) return null;

  return async ({ user, url, database, fail }) => {
    if (method !== "GET") fail(405, "Method not allowed.");
    const params = url.searchParams;
    const trends = dashboard?.[1] === "trends" || campaignRoute?.[2] === "trends";
    const scope = report?.[1] ?? (campaignRoute || report?.[2] ? "campaign" : creatorRoute || report?.[3] ? "creator" : "platform");
    const campaignId = campaignRoute?.[1] ?? report?.[2];
    const campaign = campaignId ? decodeURIComponent(campaignId) : params.get("campaign_id");
    const creator = creatorRoute?.[1] ?? report?.[3] ?? (creatorRoute ? user.id : params.get("creator_user_id"));
    if (creator !== null && !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(creator)) fail(422, "Invalid creator ID.");
    const dates = range(params, fail, trends);
    const limit = Number(params.get("limit") ?? 25);
    const page = Number(params.get("page") ?? 1);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(page) || page < 1 || page > 10000) {
      fail(422, "Invalid report pagination.");
    }
    const filters = { limit, offset: (page - 1) * limit };
    for (const [key, values] of Object.entries(lists)) {
      const value = params.get(key);
      if (value !== null && !values.includes(value)) fail(422, `Invalid ${key}.`);
      if (value !== null) filters[key] = value;
    }
    const currency = params.get("currency");
    const platform = params.get("platform");
    if (currency !== null && !/^[A-Z]{3}$/.test(currency)) fail(422, "Invalid currency.");
    if (platform !== null && !/^[a-z0-9_-]{1,60}$/i.test(platform)) fail(422, "Invalid platform.");
    if (currency) filters.currency = currency;
    if (platform) filters.platform = platform.toLowerCase();
    if (creator) filters.creator = creator;
    const rpc = (name, payload) => database(`rpc/${name}`, { method: "POST", body: JSON.stringify(payload) });
    if (trends) {
      const grain = params.get("interval") ?? "day";
      if (!["day", "week", "month"].includes(grain)) fail(422, "Invalid trend interval.");
      return { data: await rpc("noor_analytics_trends", { campaign, from_date: dates.from, to_date: dates.to, grain, filters }),
        meta: { ...dates, interval: grain, timezone: "Asia/Jakarta" } };
    }
    if (dates.from) {
      filters.from_at = `${dates.from}T00:00:00+07:00`;
      filters.to_at = `${dates.to}T00:00:00+07:00`;
    }
    const format = params.get("format") ?? "csv";
    if (report?.[4] && !["csv", "excel"].includes(format)) fail(422, "Use CSV or Excel export.");
    const data = await rpc("noor_analytics_report", { scope, campaign, creator, filters });
    if (report?.[4]) {
      return { download: format === "excel"
        ? { body: reportExcelXml(data), contentType: "application/vnd.ms-excel", filename: "noor-report.xml" }
        : { body: reportCsv(data), contentType: "text/csv", filename: "noor-report.csv" } };
    }
    if (campaignRoute?.[2] === "funnel") return { data: {
      ...data.applications, selection: data.selection, completed_assignments: data.assignments.completed,
    }, meta: { ...dates, timezone: "Asia/Jakarta" } };
    const key = campaignRoute?.[2] === "funnel" ? "applications"
      : creatorRoute?.[2] === "campaigns" ? "participation_history"
      : (campaignRoute?.[2] ?? creatorRoute?.[2] ?? dashboard?.[1]);
    const section = key === "financial" ? "financial_by_currency" : key;
    return { data: section && Object.hasOwn(data, section) ? data[section] : data,
      meta: { ...dates, timezone: "Asia/Jakarta", page, limit } };
  };
}
