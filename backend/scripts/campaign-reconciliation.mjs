#!/usr/bin/env node
// Read-only campaign reconciliation. Supports Supabase REST GET or a restricted PostgreSQL reader.
// PostgreSQL mode must be explicitly selected with RECONCILIATION_MODE=postgres.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outputPath = path.resolve(process.argv[2] ?? path.join(root, "CAMPAIGN_RECONCILIATION_REPORT.md"));
const baseUrl = process.env.SUPABASE_URL;
const apiKey = process.env.SUPABASE_ANON_KEY;
const token = process.env.SUPABASE_RECONCILIATION_TOKEN;
const apiOrigin = process.env.RECONCILIATION_API_ORIGIN;

const safeFields = ["name", "brand", "goal", "budget", "spent", "start", "end", "status", "color"];
const versionFields = ["name", "brand", "objective", "budget", "currency", "status", "registration_start", "registration_deadline", "starts_at", "ends_at", "description", "category", "cover_url", "platforms"];
const relationTables = [
  ["applications", "campaign_applications"],
  ["assignments", "campaign_assignments"],
  ["expenses", "campaign_expenses"],
  ["creator fees", "campaign_creator_fees"],
  ["financial history", "campaign_financial_history"],
  ["performance measurements", "campaign_performance_measurements"],
  ["notification events", "notification_events"],
];

function md(value) {
  return String(value ?? "—").replaceAll("|", "\\|").replaceAll("\n", " ");
}
function val(value) {
  if (value === null || value === undefined || value === "") return null;
  return typeof value === "string" ? value.trim() : value;
}
function parseDate(value) {
  if (typeof value !== "string" || !value.trim()) return { kind: "missing" };
  const text = value.trim();
  // Require an explicit offset; date-only and display strings remain ambiguous.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return { kind: "ambiguous" };
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? { kind: "valid", iso: new Date(ms).toISOString() } : { kind: "invalid" };
}
function statusMapping(status) {
  const s = String(status ?? "").trim().toLowerCase();
  const map = new Map([
    ["draft", "draft"], ["active", "in_progress"], ["in progress", "in_progress"],
    ["completed", "completed"], ["cancelled", "cancelled"],
    ["registration closed", "registration_closed"],
  ]);
  return map.has(s) ? map.get(s) : "manual_review";
}
async function getRows(table, select) {
  const all = [];
  let expectedTotal;
  for (let offset = 0; ; offset += 1000) {
    const url = new URL(`/rest/v1/${table}`, baseUrl);
    url.searchParams.set("select", select);
    url.searchParams.set("order", table === "shared_campaign_records" ? "id.asc" : "campaign_id.asc");
    url.searchParams.set("limit", "1000");
    url.searchParams.set("offset", String(offset));
    const response = await fetch(url, {
      method: "GET",
      headers: {
        apikey: apiKey, authorization: `Bearer ${token}`, accept: "application/json",
        Prefer: "count=exact",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`Read of ${table} failed with HTTP ${response.status}.`);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error(`Unexpected response while reading ${table}.`);
    const range = response.headers.get("content-range") ?? "";
    const total = Number(range.split("/")[1]);
    if (!Number.isSafeInteger(total) || total < 0) {
      throw new Error(`Exact readable row count for ${table} is unavailable.`);
    }
    if (expectedTotal === undefined) expectedTotal = total;
    else if (expectedTotal !== total) throw new Error(`Row count for ${table} changed during reconciliation; rerun against a stable snapshot.`);
    all.push(...rows);
    if (rows.length < 1000) {
      if (all.length !== expectedTotal) throw new Error(`Read of ${table} returned ${all.length} of ${expectedTotal} rows.`);
      return all;
    }
  }
}
async function countRelation(table, campaignId) {
  const url = new URL(`/rest/v1/${table}`, baseUrl);
  url.searchParams.set("select", "id");
  url.searchParams.set("campaign_id", `eq.${campaignId}`);
  url.searchParams.set("limit", "1");
  const response = await fetch(url, {
    method: "GET",
    headers: { apikey: apiKey, authorization: `Bearer ${token}`, accept: "application/json", Prefer: "count=exact" },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) return { error: `HTTP ${response.status}` };
  const range = response.headers.get("content-range") ?? "";
  const total = Number(range.split("/")[1]);
  return Number.isFinite(total) ? { count: total } : { error: "Exact count unavailable" };
}

function classify(legacy, current) {
  const issues = [];
  let nearMatch = false;
  const lr = legacy.record && typeof legacy.record === "object" ? legacy.record : {};
  const comparisons = [
    ["name", lr.name, current.name], ["brand", lr.brand, current.brand],
    ["goal → objective", lr.goal, current.objective],
  ];
  for (const [field, left, right] of comparisons) {
    if (val(left) !== val(right)) issues.push(`${field}: legacy/versioned differ`);
    else if (left !== right) nearMatch = true;
  }
  if (val(lr.budget) !== val(current.budget)) {
    const leftAmount = Number(lr.budget), rightAmount = Number(current.budget);
    if (lr.budget !== null && lr.budget !== undefined && Number.isFinite(leftAmount) && leftAmount === rightAmount) nearMatch = true;
    else issues.push("budget: legacy/versioned differ");
  } else if (lr.budget !== current.budget) nearMatch = true;
  const lifecycle = statusMapping(lr.status);
  if (lifecycle === "manual_review") issues.push(`status '${md(lr.status)}' has no safe mapping`);
  else if (lifecycle !== current.status) issues.push(`status mapping '${lifecycle}' differs from versioned '${md(current.status)}'`);
  else if (String(lr.status).trim() !== current.status) nearMatch = true;
  for (const [field, versionField] of [["start", "registration_start"], ["end", "registration_deadline"]]) {
    const parsed = parseDate(lr[field]);
    if (parsed.kind === "ambiguous" || parsed.kind === "invalid") issues.push(`${field}: ${parsed.kind} legacy date`);
    else if (parsed.kind === "valid") {
      const currentDate = current[versionField] instanceof Date
        ? { kind: "valid", iso: current[versionField].toISOString() }
        : parseDate(current[versionField]);
      if (currentDate.kind !== "valid") issues.push(`${field}: legacy date has no valid ${versionField}`);
      else if (parsed.iso !== currentDate.iso) issues.push(`${field}: legacy/versioned dates differ`);
    }
  }
  if (lr.spent !== undefined && lr.spent !== null) issues.push("spent: legacy display value has no safe 1:1 mapping to settled expenses");
  const invalid = issues.some((x) => /date|no safe mapping/.test(x));
  const conflict = issues.some((x) => /differ|status mapping/.test(x));
  const category = invalid ? "Invalid or ambiguous data"
    : conflict ? "Conflicting fields" : nearMatch ? "Near match" : "Exact match";
  return { category, needsManualReview: invalid || conflict || issues.some((x) => /spent/.test(x)), issues };
}

async function writeDatasetReport({ legacyRows, versionedRows, getRelations, accessMethod, project, securityAudit }) {
  const legacy = new Map(legacyRows.map((row) => [String(row.id), row]));
  const versioned = new Map(versionedRows.map((row) => [String(row.campaign_id), row]));
  const ids = [...new Set([...legacy.keys(), ...versioned.keys()])].sort();
  const reportRows = [];
  for (const id of ids) {
    const l = legacy.get(id), v = versioned.get(id);
    let category, issues = [];
    let needsManualReview = false;
    if (l && !v) { category = "Legacy only"; issues.push("No campaign_details row with the same ID"); needsManualReview = true; }
    else if (!l && v) { category = "Versioned only"; issues.push("No shared_campaign_records row with the same ID"); needsManualReview = true; }
    else ({ category, needsManualReview, issues } = classify(l, v));
    const relations = v ? await getRelations(id) : {};
    const hasRelations = Object.values(relations).some((x) => (x.count ?? 0) > 0 || x.error || x.unavailable);
    if (hasRelations) needsManualReview = true;
    reportRows.push({ id, category, needsManualReview, issues, relations });
  }
  const categories = ["Exact match", "Near match", "Legacy only", "Versioned only", "Conflicting fields", "Invalid or ambiguous data"];
  const counts = Object.fromEntries([...categories, "Requires manual review"].map((k) => [k,
    k === "Requires manual review" ? reportRows.filter((r) => r.needsManualReview).length : reportRows.filter((r) => r.category === k).length]));
  const lines = [
    "# Campaign Reconciliation Report", "",
    `Generated: ${new Date().toISOString()}`, `Project: ${md(project)}`, `Access method: ${md(accessMethod)}`, "",
    "## Scope", "",
    "Read-only campaign data and aggregate relation counts. Creator personal fields and credentials are excluded.", "",
    `- shared_campaign_records: ${legacyRows.length}`,
    `- campaign_details: ${versionedRows.length}`,
    ...(securityAudit ? [`- Effective non-system EXECUTE functions: none; pg_catalog function audit rows: ${securityAudit.effectivePgCatalogExecute?.length ?? 0}`] : []),
    "", "## Classification counts", "",
    "| Classification | Count |", "|---|---:|",
    ...Object.entries(counts).map(([k, n]) => `| ${k} | ${n} |`),
    "", "## Campaigns", "", "| Campaign ID | Classification | Manual review | Issues | Relationship counts |", "|---|---|---|---|---|",
    ...reportRows.map((r) => `| ${md(r.id)} | ${r.category} | ${r.needsManualReview ? "yes" : "no"} | ${md(r.issues.join("; ") || "—")} | ${md(Object.entries(r.relations).map(([k,v]) => `${k}: ${v.count ?? v.error ?? (v.unavailable ? "unavailable" : "0")}`).join(", ") || "none detected")} |`),
    "", "## Caveats", "",
    "Exact match is limited to fields with a direct, non-ambiguous mapping. Legacy dates are not converted from display strings. Missing relation-table access is reported as unavailable, not zero. PostgreSQL mode uses a repeatable-read, read-only transaction.", "",
  ];
  await fs.writeFile(outputPath, `${lines.join("\n")}\n`, { mode: 0o600 });
  console.log(`Wrote ${outputPath}`);
}

if (process.env.DATABASE_URL && process.env.RECONCILIATION_MODE === "postgres") {
  try {
    const { Pool } = await import("pg");
    const { runPostgresReconciliation } = await import("./campaign-reconciliation-postgres.mjs");
    const result = await runPostgresReconciliation({
      Pool,
      connectionString: process.env.DATABASE_URL,
      legacyProjectionSha256: process.env.RECONCILIATION_LEGACY_VIEW_SHA256,
    });
    const host = new URL(process.env.DATABASE_URL).hostname;
    await writeDatasetReport({
      ...result,
      accessMethod: "PostgreSQL read-only role campaign_recon_reader",
      project: process.env.RECONCILIATION_PROJECT_LABEL || host,
      getRelations: async (id) => Object.fromEntries(Object.entries(result.relationCounts).map(([label, values]) => [
        label,
        values.unavailable ? { unavailable: true }
          : { count: values[id] ?? 0 },
      ])),
    });
  } catch (error) {
    const failureReport = [
      "# Campaign Reconciliation Report", "",
      `Generated: ${new Date().toISOString()}`, "",
      "## Status", "",
      "PostgreSQL reconciliation failed. No record counts or zero-value findings are reported.", "",
      "Reason: PostgreSQL connection, reader-role validation, or read-only query failed. Sensitive connection details were suppressed.", "",
      "No data was changed. Check the local reader-role configuration and retry.", "",
    ].join("\n");
    await fs.writeFile(outputPath, failureReport, { mode: 0o600 });
    console.error(`Read-only PostgreSQL reconciliation failed. A failure report was written to ${outputPath}.`);
    process.exitCode = 1;
  }
} else if (process.env.DATABASE_URL) {
  console.error("DATABASE_URL is set, but RECONCILIATION_MODE=postgres was not explicitly selected. No database connection was made.");
  process.exitCode = 2;
} else if (!baseUrl || !apiKey || !token || !apiOrigin) {
  console.error("Missing required reconciliation configuration. Set SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_RECONCILIATION_TOKEN, and RECONCILIATION_API_ORIGIN. No database request was made.");
  process.exitCode = 2;
} else {
  try {
    const roleResponse = await fetch(new URL("/api/v1/auth/me", apiOrigin), {
      method: "GET",
      headers: { authorization: `Bearer ${token}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!roleResponse.ok) throw new Error(`Admin access preflight failed with HTTP ${roleResponse.status}. No table report was generated.`);
    const rolePayload = await roleResponse.json();
    if (rolePayload?.data?.role !== "admin") throw new Error("Admin access preflight did not confirm the admin role. No table report was generated.");

    const [legacyRows, versionedRows] = await Promise.all([
      getRows("shared_campaign_records", "id,record,updated_at"),
      getRows("campaign_details", versionFields.join(",")),
    ]);
    await writeDatasetReport({
      legacyRows,
      versionedRows,
      accessMethod: "Supabase REST GET with temporary Admin session",
      project: process.env.RECONCILIATION_PROJECT_LABEL || new URL(baseUrl).hostname,
      getRelations: async (id) => {
        const results = await Promise.all(relationTables.map(async ([label, table]) => [label, await countRelation(table, id)]));
        return Object.fromEntries(results.filter(([, result]) => result.count > 0 || result.error));
      },
    });
  } catch (error) {
    const allowedReasons = [
      /^Admin access preflight failed with HTTP \d+\. No table report was generated\.$/,
      /^Admin access preflight did not confirm the admin role\. No table report was generated\.$/,
      /^Read of [a-z_]+ failed with HTTP \d+\.$/,
      /^Unexpected response while reading [a-z_]+\.$/,
      /^Exact readable row count for [a-z_]+ is unavailable\.$/,
      /^Row count for [a-z_]+ changed during reconciliation; rerun against a stable snapshot\.$/,
      /^Read of [a-z_]+ returned \d+ of \d+ rows\.$/,
    ];
    const safeMessage = allowedReasons.some((pattern) => pattern.test(error.message ?? ""))
      ? error.message
      : "Unexpected reconciliation failure. Check local configuration; sensitive error details were suppressed.";
    const failureReport = [
      "# Campaign Reconciliation Report", "",
      `Generated: ${new Date().toISOString()}`, "",
      "## Status", "",
      "Reconciliation failed or access preflight did not pass. No record counts or zero-value findings are reported.", "",
      `Reason: ${safeMessage.replace(/[\r\n]/g, " ")}`, "",
      "No data was changed. Check the local environment configuration and RLS/table read permissions, then retry.", "",
    ].join("\n");
    await fs.writeFile(outputPath, failureReport, { mode: 0o600 });
    console.error(`Read-only reconciliation failed. A failure report was written to ${outputPath}.`);
    process.exitCode = 1;
  }
}
