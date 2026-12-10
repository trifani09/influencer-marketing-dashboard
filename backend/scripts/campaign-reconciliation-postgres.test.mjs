import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { isBooleanTrueConstNode, reconcilePostgres, runPostgresReconciliation } from "./campaign-reconciliation-postgres.mjs";

const viewDefinition = "SELECT reviewed legacy projection";
const viewSha = createHash("sha256").update(viewDefinition).digest("hex");
const trueNode = "{CONST :consttype 16 :consttypmod -1 :constcollid 0 :constlen 1 :constbyval true :constisnull false :location 10 :constvalue 1 [ 1 0 0 0 0 0 0 0 ]}";

function fixture({
  membership = false,
  publicPolicy = false,
  restrictivePolicy = false,
  policyFunction = false,
  executableUserFunction = false,
  missingColumn = null,
  wrongProjectionHash = false,
  wrongProjectionOwner = false,
  directLegacyJsonGrant = false,
  truncatePage = false,
  tableWrite = false,
  extraSelect = false,
  rlsDisabled = false,
} = {}) {
  const calls = [];
  const campaigns = {
    campaign_reconciliation_legacy_projection: [
      { campaign_id: "c1", legacy_name: "One", legacy_brand: "B", legacy_goal: "G", legacy_budget: "10", legacy_spent: null, legacy_start: null, legacy_end: null, legacy_status: "draft", updated_at: "2026-01-01T00:00:00Z" },
      { campaign_id: "c2", legacy_name: "Two", legacy_brand: "B", legacy_goal: "G", legacy_budget: "20", legacy_spent: null, legacy_start: null, legacy_end: null, legacy_status: "draft", updated_at: "2026-01-02T00:00:00Z" },
    ],
    campaign_details: [{ campaign_id: "c1", name: "One" }],
  };
  const grouped = {
    campaign_applications: [{ campaign_id: "c1", count: "2" }],
    campaign_assignments: [{ campaign_id: "c1", count: "1" }],
    campaign_expenses: [{ campaign_id: "c2", count: "3" }],
    campaign_creator_fees: [],
    campaign_creator_payments: [],
    campaign_financial_history: [],
    campaign_performance_measurements: [],
    notification_events: [],
  };
  const client = {
    async query(sql, params = []) {
      const text = sql.replace(/\s+/g, " ").trim();
      calls.push({ text, params });
      if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT)/.test(text)) return { rows: [] };
      if (text === "SHOW transaction_read_only") return { rows: [{ transaction_read_only: "on" }] };
      if (text.includes("FROM pg_catalog.pg_roles r WHERE r.rolname = $1::name")) {
        const role = params[0];
        return { rows: [{ session_user: "campaign_recon_reader", current_user: "campaign_recon_reader",
          role_oid: role === "campaign_recon_reader" ? "100" : "101", rolsuper: false,
          rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolinherit: false,
          rolcanlogin: role === "campaign_recon_reader" }] };
      }
      if (text.startsWith("WITH RECURSIVE role_memberships")) {
        return { rows: membership ? [{ member_of: "report_admin" }] : [] };
      }
      if (text.includes("has_function_privilege(r.oid, p.oid")) {
        const roles = params[0];
        const signatures = [
          ["count", "", "a"], ["current_database", "", "f"],
          ["has_column_privilege", "name, oid, smallint, text", "f"],
          ["has_database_privilege", "name, name, text", "f"],
          ["has_function_privilege", "oid, oid, text", "f"],
          ["has_schema_privilege", "name, oid, text", "f"],
          ["has_table_privilege", "name, oid, text", "f"],
          ["jsonb_object_field_text", "jsonb, text", "f"],
          ["pg_get_function_identity_arguments", "oid", "f"],
          ["pg_get_viewdef", "oid, boolean", "f"],
        ];
        const rows = roles.flatMap((role) => signatures.map(([proname, identity_arguments, prokind]) => ({
          nspname: "pg_catalog", proname, identity_arguments, prokind, checked_role: role, can_execute: true,
        })));
        if (executableUserFunction) rows.push({ nspname: "public", proname: "noor_write_campaign", checked_role: roles[0], can_execute: true });
        return { rows };
      }
      if (text.includes("pg_get_viewdef(c.oid, true)")) {
        return { rows: [{ relkind: "v", reloptions: ["security_barrier=true"],
          owner_name: wrongProjectionOwner ? "postgres" : "campaign_recon_projection_owner",
          view_definition: wrongProjectionHash ? "changed projection" : viewDefinition,
          column_names: ["campaign_id", "legacy_name", "legacy_brand", "legacy_goal", "legacy_budget", "legacy_spent", "legacy_start", "legacy_end", "legacy_status", "updated_at"],
          column_types: ["text", "text", "text", "text", "text", "text", "text", "text", "text", "timestamptz"],
          source_relations: ["shared_campaign_records"], source_columns: ["id", "record", "updated_at"] }] };
      }
      if (text.includes("AS has_direct_select")) {
        return { rows: [{ has_direct_select: directLegacyJsonGrant }] };
      }
      if (text.includes("has_table_privilege($2::name, c.oid")) {
        return { rows: [{ relation_oid: "200", relkind: params[0] === "campaign_reconciliation_legacy_projection" ? "v" : "r",
          rls_enabled: true, rls_forced: false, owner_name: "table_owner",
          can_insert: tableWrite, can_update: false, can_delete: false, can_truncate: false,
          can_references: false, can_trigger: false, can_create_in_schema: false,
          can_create_in_database: false, can_create_temp: false }] };
      }
      if (text.includes("AS has_extra_select")) return { rows: [{ has_extra_select: extraSelect }] };
      if (text.includes("has_column_privilege($3::name, c.oid, a.attnum")) {
        const table = params[0], column = params[1], role = params[2];
        const hasPrivilege = !(missingColumn === `${role}.${table}.${column}`);
        return { rows: hasPrivilege ? [{ attname: column, can_select: true, can_insert: false, can_update: false, can_references: false }] : [] };
      }
      if (text.includes("SELECT c.relrowsecurity AS rls_enabled")) return { rows: [{ rls_enabled: !rlsDisabled, rls_forced: false }] };
      if (text.includes("FROM pg_catalog.pg_policy p")) {
        const table = params[0], role = params[1];
        const rows = [{ polname: `reader_${table}`, polcmd: "r", polpermissive: true,
          targets_role: true, targets_public: false, targets_only_role: true,
          qual_tree: trueNode, uses_function: false }];
        if (publicPolicy) rows.push({ polname: `public_${table}`, polcmd: "r", polpermissive: true,
          targets_role: false, targets_public: true, targets_only_role: false,
          qual_tree: trueNode, uses_function: false });
        if (restrictivePolicy) rows.push({ polname: `restrict_${table}`, polcmd: "r", polpermissive: false,
          targets_role: true, targets_public: false, targets_only_role: true,
          qual_tree: "{FUNCEXPR :funcid 999}", uses_function: policyFunction });
        return { rows: role === "campaign_recon_projection_owner" && table !== "shared_campaign_records" ? [] : rows };
      }
      const exactCount = text.match(/SELECT count\(\*\)::bigint AS total FROM public\.(campaign_reconciliation_legacy_projection|campaign_details)$/);
      if (exactCount) return { rows: [{ total: String(campaigns[exactCount[1]].length) }] };
      const campaignPage = text.match(/FROM public\.(campaign_reconciliation_legacy_projection|campaign_details) ORDER BY campaign_id LIMIT/);
      if (campaignPage) {
        const rows = campaigns[campaignPage[1]].slice(params[1], params[1] + params[0]);
        return { rows: truncatePage ? rows.slice(0, -1) : rows };
      }
      if (text.includes("SELECT count(*)::bigint AS total FROM (SELECT")) {
        const table = text.includes("campaign_creator_payments") ? "campaign_creator_payments"
          : text.match(/FROM public\.(\w+) GROUP BY campaign_id\) grouped/)[1];
        return { rows: [{ total: String(grouped[table].length) }] };
      }
      if (text.startsWith("SELECT * FROM (SELECT")) {
        const table = text.includes("campaign_creator_payments") ? "campaign_creator_payments"
          : text.match(/FROM public\.(\w+)/)[1];
        return { rows: grouped[table].slice(params[1], params[1] + params[0]) };
      }
      throw new Error(`Unexpected mock query: ${text}`);
    },
  };
  return { client, calls };
}

test("accepts only the structurally encoded PostgreSQL bool true CONST", () => {
  assert.equal(isBooleanTrueConstNode(trueNode), true);
  assert.equal(isBooleanTrueConstNode("{FUNCEXPR :funcid 123}"), false);
  assert.equal(isBooleanTrueConstNode("{CONST :consttype 16 :consttypmod -1 :constcollid 0 :constlen 1 :constbyval true :constisnull false :location 10 :constvalue 1 [ 0 0 0 0 0 0 0 0 ]}"), false);
});

test("reads through the verified projection and completes exact paginated reconciliation", async () => {
  const { client, calls } = fixture();
  const result = await reconcilePostgres(client, { pageSize: 1, legacyProjectionSha256: viewSha });
  assert.equal(result.totals.shared_campaign_records, 2);
  assert.equal(result.totals.campaign_details, 1);
  assert.equal(result.legacyRows[0].record.name, "One");
  assert.deepEqual(result.relationCounts.applications, { c1: 2 });
  assert.equal(calls.some(({ text }) => text.includes("SELECT id, record, updated_at FROM public.shared_campaign_records")), false);
  assert.equal(calls.at(-1).text, "COMMIT");
  for (const { text } of calls) assert.match(text, /^(BEGIN|SELECT|WITH RECURSIVE|SHOW|COMMIT|ROLLBACK)\b/i);
});

test("rejects direct and indirect role membership before any campaign read", async () => {
  const { client, calls } = fixture({ membership: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /direct or indirect role membership/);
  assert.equal(calls.some(({ text }) => text.includes("FROM public.campaign_details")), false);
  assert.equal(calls.at(-1).text, "ROLLBACK");
});

test("rejects a SELECT policy targeted to PUBLIC", async () => {
  const { client } = fixture({ publicPolicy: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /PUBLIC SELECT policy/);
});

test("rejects restrictive policies that cannot be proven to preserve every row", async () => {
  const { client } = fixture({ restrictivePolicy: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /Unverifiable or row-filtering SELECT policy/);
});

test("rejects policy expressions that depend on functions", async () => {
  const { client } = fixture({ restrictivePolicy: true, policyFunction: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /Unverifiable or row-filtering SELECT policy/);
});

test("rejects effective user-defined EXECUTE privileges, including PUBLIC-derived access", async () => {
  const { client } = fixture({ executableUserFunction: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /Unexpected effective EXECUTE privileges/);
});

test("rejects an incomplete SELECT column grant", async () => {
  const { client } = fixture({ missingColumn: "campaign_recon_reader.campaign_details.objective" });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /column privilege check failed/);
});

test("rejects table write privileges and surplus SELECT columns", async () => {
  const writable = fixture({ tableWrite: true });
  await assert.rejects(reconcilePostgres(writable.client, { legacyProjectionSha256: viewSha }), /Write or DDL privilege detected/);
  const surplus = fixture({ extraSelect: true });
  await assert.rejects(reconcilePostgres(surplus.client, { legacyProjectionSha256: viewSha }), /Unneeded SELECT column privilege/);
});

test("rejects disabled RLS rather than assuming a named policy is enforced", async () => {
  const { client } = fixture({ rlsDisabled: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /RLS is not enabled/);
});

test("rejects a projection view whose reviewed fingerprint or owner differs", async () => {
  const wrongHash = fixture({ wrongProjectionHash: true });
  await assert.rejects(reconcilePostgres(wrongHash.client, { legacyProjectionSha256: viewSha }), /definition fingerprint/);
  const wrongOwner = fixture({ wrongProjectionOwner: true });
  await assert.rejects(reconcilePostgres(wrongOwner.client, { legacyProjectionSha256: viewSha }), /definition fingerprint/);
});

test("rejects direct reader access to the entire legacy JSONB column", async () => {
  const { client } = fixture({ directLegacyJsonGrant: true });
  await assert.rejects(reconcilePostgres(client, { legacyProjectionSha256: viewSha }), /direct SELECT on the legacy source/);
});

test("rejects an unverified projection fingerprint and incomplete pages without returning results", async () => {
  const missingFingerprint = fixture();
  await assert.rejects(reconcilePostgres(missingFingerprint.client), /reviewed RECONCILIATION_LEGACY_VIEW_SHA256/);
  const incomplete = fixture({ truncatePage: true });
  await assert.rejects(reconcilePostgres(incomplete.client, { pageSize: 1, legacyProjectionSha256: viewSha }), /Incomplete page/);
});

test("always releases the client and closes the pool", async () => {
  let released = false, ended = false;
  const { client } = fixture();
  class Pool {
    constructor(options) { assert.equal(options.max, 1); }
    async connect() { return { ...client, release() { released = true; } }; }
    async end() { ended = true; }
  }
  await runPostgresReconciliation({ Pool, connectionString: "postgresql://unused", legacyProjectionSha256: viewSha });
  assert.equal(released, true);
  assert.equal(ended, true);
});

test("requires the reviewed projection fingerprint before opening a connection pool", async () => {
  let created = false;
  class Pool {
    constructor() { created = true; }
  }
  await assert.rejects(runPostgresReconciliation({ Pool, connectionString: "postgresql://unused" }), /before connecting/);
  assert.equal(created, false);
});
