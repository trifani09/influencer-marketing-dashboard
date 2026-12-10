import { createHash } from "node:crypto";

const projection = {
  table: "campaign_reconciliation_legacy_projection",
  columns: ["campaign_id", "legacy_name", "legacy_brand", "legacy_goal", "legacy_budget", "legacy_spent", "legacy_start", "legacy_end", "legacy_status", "updated_at"],
  sql: `SELECT campaign_id, legacy_name, legacy_brand, legacy_goal, legacy_budget,
      legacy_spent, legacy_start, legacy_end, legacy_status, updated_at
    FROM public.campaign_reconciliation_legacy_projection
    ORDER BY campaign_id LIMIT $1 OFFSET $2`,
};

const campaignQueries = [
  {
    key: "campaign_reconciliation_legacy_projection",
    outputKey: "shared_campaign_records",
    columns: projection.columns,
    sql: projection.sql,
  },
  {
    key: "campaign_details",
    outputKey: "campaign_details",
    columns: ["campaign_id", "name", "brand", "objective", "budget", "currency", "status", "registration_start", "registration_deadline", "starts_at", "ends_at", "description", "category", "cover_url", "platforms"],
    sql: `SELECT campaign_id, name, brand, objective, budget, currency, status,
      registration_start, registration_deadline, starts_at, ends_at, description,
      category, cover_url, platforms
      FROM public.campaign_details ORDER BY campaign_id LIMIT $1 OFFSET $2`,
  },
];

const relationQueries = [
  { label: "applications", table: "campaign_applications", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.campaign_applications GROUP BY campaign_id" },
  { label: "assignments", table: "campaign_assignments", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.campaign_assignments GROUP BY campaign_id" },
  { label: "expenses", table: "campaign_expenses", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.campaign_expenses GROUP BY campaign_id" },
  { label: "creator fees", table: "campaign_creator_fees", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.campaign_creator_fees GROUP BY campaign_id" },
  { label: "creator payments", table: "campaign_creator_payments", columns: ["fee_id"], extraTables: [{ table: "campaign_creator_fees", columns: ["id", "campaign_id"] }], grouped: "SELECT f.campaign_id, count(*)::bigint AS count FROM public.campaign_creator_payments p JOIN public.campaign_creator_fees f ON f.id = p.fee_id GROUP BY f.campaign_id" },
  { label: "financial history", table: "campaign_financial_history", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.campaign_financial_history GROUP BY campaign_id" },
  { label: "performance measurements", table: "campaign_performance_measurements", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.campaign_performance_measurements GROUP BY campaign_id" },
  { label: "notification events", table: "notification_events", columns: ["campaign_id"], grouped: "SELECT campaign_id, count(*)::bigint AS count FROM public.notification_events GROUP BY campaign_id" },
];

const READER_ROLE = "campaign_recon_reader";
const PROJECTION_OWNER = "campaign_recon_projection_owner";
const READER_BUILTINS = [
  ["count", "", "a"],
  ["current_database", "", "f"],
  ["has_column_privilege", "name, oid, smallint, text", "f"],
  ["has_database_privilege", "name, name, text", "f"],
  ["has_function_privilege", "oid, oid, text", "f"],
  ["has_schema_privilege", "name, oid, text", "f"],
  ["has_table_privilege", "name, oid, text", "f"],
  ["pg_get_function_identity_arguments", "oid", "f"],
  ["pg_get_viewdef", "oid, boolean", "f"],
];
const PROJECTION_OWNER_BUILTINS = [["jsonb_object_field_text", "jsonb, text", "f"]];

function assertCount(value, label) {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`Exact count unavailable for ${label}.`);
  return count;
}

function assertOnlyReadStatements(calls) {
  for (const sql of calls) {
    if (!/^(BEGIN|SELECT|WITH RECURSIVE|SHOW|SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT|COMMIT|ROLLBACK)\b/i.test(sql.trim())) {
      throw new Error("Unexpected non-read SQL statement in reconciliation adapter.");
    }
  }
}

/**
 * PostgreSQL's pg_node_tree is an internal format. Accept only a single bool
 * CONST node whose catalog fields encode true. Unknown server formats fail closed.
 */
export function isBooleanTrueConstNode(tree) {
  if (typeof tree !== "string" || !tree.startsWith("{CONST ") || !tree.endsWith("}")) return false;
  const fields = Object.fromEntries([...tree.matchAll(/:(consttype|consttypmod|constcollid|constlen|constbyval|constisnull|location|constvalue)\s+([^:]+?)(?=\s+:[a-z]|\s*\}$)/g)]
    .map((match) => [match[1], match[2].trim()]));
  const required = ["consttype", "consttypmod", "constcollid", "constlen", "constbyval", "constisnull", "constvalue"];
  if (required.some((field) => !(field in fields))) return false;
  if (fields.consttype !== "16" || fields.consttypmod !== "-1" || fields.constcollid !== "0"
    || fields.constlen !== "1" || fields.constbyval !== "true" || fields.constisnull !== "false") return false;
  const bytes = fields.constvalue.match(/^1\s+\[\s*([\d\s-]+)\s*\]$/);
  if (!bytes) return false;
  const octets = bytes[1].trim().split(/\s+/).map(Number);
  return octets.length === 8 && octets[0] === 1 && octets.slice(1).every((byte) => byte === 0);
}

async function verifyIdentityAndMembership(client, roleName, { login }) {
  const identity = await client.query(`
    SELECT session_user, current_user, r.oid::text AS role_oid, r.rolsuper,
      r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolinherit, r.rolcanlogin
    FROM pg_catalog.pg_roles r WHERE r.rolname = $1::name
  `, [roleName]);
  const actor = identity.rows?.[0];
  const identityMismatch = login
    ? actor?.session_user !== roleName || actor?.current_user !== roleName
    : actor?.session_user !== READER_ROLE || actor?.current_user !== READER_ROLE;
  if (!actor || identityMismatch || actor.rolsuper || actor.rolbypassrls
    || actor.rolcreatedb || actor.rolcreaterole
    || actor.rolinherit || actor.rolcanlogin !== login) {
    throw new Error(`Database session or role attributes are unsafe for ${roleName}.`);
  }

  const membership = await client.query(`
    WITH RECURSIVE role_memberships(role_oid, path) AS (
      SELECT m.roleid, ARRAY[r.oid, m.roleid]::oid[]
      FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid = m.member
      WHERE r.rolname = $1::name
      UNION ALL
      SELECT m.roleid, rm.path || m.roleid
      FROM role_memberships rm JOIN pg_catalog.pg_auth_members m ON m.member = rm.role_oid
      WHERE NOT m.roleid = ANY(rm.path)
    )
    SELECT DISTINCT target.rolname AS member_of
    FROM role_memberships rm JOIN pg_catalog.pg_roles target ON target.oid = rm.role_oid
  `, [roleName]);
  if (!Array.isArray(membership.rows) || membership.rows.length !== 0) {
    throw new Error(`${roleName} has direct or indirect role membership; reconciliation stopped.`);
  }
}

async function verifyExecutePrivileges(client, roles) {
  const { rows } = await client.query(`
    SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS identity_arguments,
      p.prokind, r.rolname AS checked_role,
      has_function_privilege(r.oid, p.oid, 'EXECUTE') AS can_execute
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    CROSS JOIN pg_catalog.pg_roles r
    WHERE r.rolname = ANY($1::name[])
      AND ((n.nspname <> 'pg_catalog' AND has_function_privilege(r.oid, p.oid, 'EXECUTE'))
        OR n.nspname = 'pg_catalog')
    ORDER BY checked_role, n.nspname, p.proname, p.oid
  `, [roles]);
  if (!Array.isArray(rows)) throw new Error("EXECUTE privilege audit returned no verifiable result.");
  const unexpected = rows.filter((row) => row.nspname !== "pg_catalog" && row.can_execute);
  if (unexpected.length) {
    const functions = unexpected.map((row) => `${row.checked_role}:${row.nspname}.${row.proname}`);
    throw new Error(`Unexpected effective EXECUTE privileges, including possible PUBLIC grants: ${functions.join(", ")}`);
  }
  for (const role of roles) {
    const allowed = new Set(rows.filter((row) => row.checked_role === role && row.nspname === "pg_catalog" && row.can_execute)
      .map((row) => `${row.proname}|${row.identity_arguments}|${row.prokind}`));
    const required = role === PROJECTION_OWNER ? PROJECTION_OWNER_BUILTINS : READER_BUILTINS;
    const missing = required.filter(([name, args, kind]) => !allowed.has(`${name}|${args}|${kind}`));
    if (missing.length) throw new Error(`Required pg_catalog EXECUTE privileges are unavailable for ${role}: ${missing.map(([name, args]) => `${name}(${args})`).join(", ")}`);
  }
  return rows.filter((row) => row.nspname === "pg_catalog" && row.can_execute)
    .map((row) => ({ role: row.checked_role, function: row.proname, identityArguments: row.identity_arguments, kind: row.prokind }));
}

async function verifyTablePrivileges(client, table, columns, roleName = READER_ROLE) {
  const { rows } = await client.query(`
    SELECT c.oid::text AS relation_oid, c.relkind, c.relrowsecurity AS rls_enabled,
      c.relforcerowsecurity AS rls_forced, owner.rolname AS owner_name,
      has_table_privilege($2::name, c.oid, 'INSERT') AS can_insert,
      has_table_privilege($2::name, c.oid, 'UPDATE') AS can_update,
      has_table_privilege($2::name, c.oid, 'DELETE') AS can_delete,
      has_table_privilege($2::name, c.oid, 'TRUNCATE') AS can_truncate,
      has_table_privilege($2::name, c.oid, 'REFERENCES') AS can_references,
      has_table_privilege($2::name, c.oid, 'TRIGGER') AS can_trigger,
      has_schema_privilege($2::name, n.oid, 'CREATE') AS can_create_in_schema,
      has_database_privilege($2::name, current_database(), 'CREATE') AS can_create_in_database,
      has_database_privilege($2::name, current_database(), 'TEMP') AS can_create_temp
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_roles owner ON owner.oid = c.relowner
    WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r','p','v')
  `, [table, roleName]);
  const relation = rows?.[0];
  if (!relation || relation.owner_name === roleName) throw new Error(`Required relation or safe ownership unavailable: public.${table}.`);
  if (relation.can_insert || relation.can_update || relation.can_delete || relation.can_truncate
    || relation.can_references || relation.can_trigger || relation.can_create_in_schema
    || relation.can_create_in_database || relation.can_create_temp) {
    throw new Error(`Write or DDL privilege detected for ${READER_ROLE} on public.${table}.`);
  }

  for (const column of columns) {
    const privilege = await client.query(`
      SELECT a.attname,
        has_column_privilege($3::name, c.oid, a.attnum, 'SELECT') AS can_select,
        has_column_privilege($3::name, c.oid, a.attnum, 'INSERT') AS can_insert,
        has_column_privilege($3::name, c.oid, a.attnum, 'UPDATE') AS can_update,
        has_column_privilege($3::name, c.oid, a.attnum, 'REFERENCES') AS can_references
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relname = $1 AND a.attname = $2
        AND a.attnum > 0 AND NOT a.attisdropped
    `, [table, column, roleName]);
    const access = privilege.rows?.[0];
    if (!access?.can_select || access.can_insert || access.can_update || access.can_references) {
      throw new Error(`Required column privilege check failed for public.${table}.${column}.`);
    }
  }
  const extraColumns = await client.query(`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relname = $1
        AND a.attnum > 0 AND NOT a.attisdropped
        AND NOT (a.attname = ANY($2::name[]))
        AND has_column_privilege($3::name, c.oid, a.attnum, 'SELECT')
    ) AS has_extra_select
  `, [table, columns, roleName]);
  if (extraColumns.rows?.[0]?.has_extra_select !== false) {
    throw new Error(`Unneeded SELECT column privilege detected on public.${table} for ${roleName}.`);
  }
  return relation;
}

async function verifySelectPolicies(client, table, roleName) {
  const relationState = await client.query(`
    SELECT c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind IN ('r','p')
  `, [table]);
  if (relationState.rows?.[0]?.rls_enabled !== true) {
    throw new Error(`RLS is not enabled on public.${table}; policy enforcement cannot be verified.`);
  }
  const result = await client.query(`
    SELECT p.polname, p.polcmd, p.polpermissive,
      p.polroles @> ARRAY[r.oid]::oid[] AS targets_role,
      p.polroles @> ARRAY[0::oid]::oid[] AS targets_public,
      p.polroles = ARRAY[r.oid]::oid[] AS targets_only_role,
      p.polqual::text AS qual_tree,
      EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid = 'pg_catalog.pg_policy'::regclass AND d.objid = p.oid
          AND d.refclassid = 'pg_catalog.pg_proc'::regclass
      ) AS uses_function
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_roles r ON r.rolname = $2::name
    WHERE n.nspname = 'public' AND c.relname = $1
      AND p.polcmd IN ('r', '*')
  `, [table, roleName]);
  if (!Array.isArray(result.rows)) throw new Error(`Cannot inspect RLS policy catalog for public.${table}.`);
  const applicable = result.rows.filter((policy) => policy.targets_role || policy.targets_public);
  if (applicable.some((policy) => policy.targets_public)) {
    throw new Error(`PUBLIC SELECT policy applies to public.${table}; reconciliation stopped.`);
  }
  if (applicable.some((policy) => !policy.targets_only_role)) {
    throw new Error(`SELECT policy is not exclusively targeted to ${roleName} on public.${table}.`);
  }
  if (applicable.some((policy) => policy.uses_function || !isBooleanTrueConstNode(policy.qual_tree))) {
    throw new Error(`Unverifiable or row-filtering SELECT policy applies to public.${table}.`);
  }
  if (!applicable.some((policy) => policy.polpermissive && policy.targets_only_role)) {
    throw new Error(`No unconditional permissive SELECT policy for ${roleName} on public.${table}.`);
  }
  // Every applicable permissive and restrictive policy was checked above. Non-applicable
  // policies cannot affect this session because the reader has no role memberships.
}

async function verifyProjectionView(client, expectedSha256) {
  if (!/^[a-f0-9]{64}$/i.test(expectedSha256 ?? "")) {
    throw new Error("A reviewed RECONCILIATION_LEGACY_VIEW_SHA256 is required.");
  }
  const result = await client.query(`
    SELECT c.relkind, c.reloptions, owner.rolname AS owner_name,
      pg_get_viewdef(c.oid, true) AS view_definition,
      ARRAY(SELECT a.attname FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid
        AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum) AS column_names,
      ARRAY(SELECT t.typname FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
        WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum) AS column_types,
      ARRAY(SELECT DISTINCT source.relname
        FROM pg_catalog.pg_rewrite rw JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.objid = rw.oid
        JOIN pg_catalog.pg_class source ON source.oid = d.refobjid
        WHERE rw.ev_class = c.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass
          AND source.oid <> c.oid AND source.relkind IN ('r','p','v','m')) AS source_relations,
      ARRAY(SELECT DISTINCT source_attr.attname
        FROM pg_catalog.pg_rewrite rw JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_rewrite'::regclass AND d.objid = rw.oid
        JOIN pg_catalog.pg_class source ON source.oid = d.refobjid
        JOIN pg_catalog.pg_attribute source_attr ON source_attr.attrelid = source.oid AND source_attr.attnum = d.refobjsubid
        WHERE rw.ev_class = c.oid AND d.refclassid = 'pg_catalog.pg_class'::regclass
          AND source.relname = 'shared_campaign_records' AND source_attr.attnum > 0
          AND NOT source_attr.attisdropped) AS source_columns
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_roles owner ON owner.oid = c.relowner
    WHERE n.nspname = 'public' AND c.relname = $1 AND c.relkind = 'v'
  `, [projection.table]);
  const view = result.rows?.[0];
  const options = view?.reloptions ?? [];
  const expectedTypes = ["text", "text", "text", "text", "text", "text", "text", "text", "text", "timestamptz"];
  const digest = view?.view_definition
    ? createHash("sha256").update(view.view_definition).digest("hex")
    : null;
  if (!view || view.relkind !== "v" || view.owner_name !== PROJECTION_OWNER
    || !options.includes("security_barrier=true") || options.includes("security_invoker=true")
    || JSON.stringify(view.column_names) !== JSON.stringify(projection.columns)
    || JSON.stringify(view.column_types) !== JSON.stringify(expectedTypes)
    || JSON.stringify(view.source_relations) !== JSON.stringify(["shared_campaign_records"])
    || JSON.stringify([...new Set(view.source_columns)].sort()) !== JSON.stringify(["id", "record", "updated_at"])
    || digest !== expectedSha256.toLowerCase()) {
    throw new Error("Legacy projection view metadata or reviewed definition fingerprint does not match.");
  }
  const sourceAccess = await client.query(`
    SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE n.nspname = 'public' AND c.relname = 'shared_campaign_records'
        AND a.attnum > 0 AND NOT a.attisdropped
        AND has_column_privilege(current_user, c.oid, a.attnum, 'SELECT')
    ) AS has_direct_select
  `);
  if (sourceAccess.rows?.[0]?.has_direct_select) {
    throw new Error("Reader has direct SELECT on the legacy source; projection-only access required.");
  }
}

async function readTable(client, spec, pageSize) {
  const countResult = await client.query(`SELECT count(*)::bigint AS total FROM public.${spec.key}`);
  const total = assertCount(countResult.rows?.[0]?.total, spec.key);
  const rows = [];
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = await client.query(spec.sql, [pageSize, offset]);
    const expected = Math.min(pageSize, total - offset);
    if (!Array.isArray(page.rows) || page.rows.length !== expected) {
      throw new Error(`Incomplete page while reading ${spec.key} at offset ${offset}.`);
    }
    rows.push(...page.rows);
  }
  if (rows.length !== total) throw new Error(`Read of ${spec.key} returned ${rows.length} of ${total} rows.`);
  return { rows, total };
}

async function readRelationCounts(client, table, groupedSql, pageSize) {
  const count = await client.query(`SELECT count(*)::bigint AS total FROM (${groupedSql}) grouped`);
  const total = assertCount(count.rows?.[0]?.total, `${table} campaign groups`);
  const byCampaign = {};
  for (let offset = 0; offset < total; offset += pageSize) {
    const page = await client.query(`SELECT * FROM (${groupedSql}) grouped ORDER BY campaign_id LIMIT $1 OFFSET $2`, [pageSize, offset]);
    const expected = Math.min(pageSize, total - offset);
    if (!Array.isArray(page.rows) || page.rows.length !== expected) {
      throw new Error(`Incomplete relationship count page for ${table} at offset ${offset}.`);
    }
    for (const row of page.rows) byCampaign[String(row.campaign_id)] = assertCount(row.count, table);
  }
  if (Object.keys(byCampaign).length !== total) throw new Error(`Incomplete relationship counts for ${table}.`);
  return byCampaign;
}

function legacyProjectionToRow(row) {
  return {
    id: row.campaign_id,
    updated_at: row.updated_at,
    record: {
      name: row.legacy_name,
      brand: row.legacy_brand,
      goal: row.legacy_goal,
      budget: row.legacy_budget,
      spent: row.legacy_spent,
      start: row.legacy_start,
      end: row.legacy_end,
      status: row.legacy_status,
    },
  };
}

/** Reads campaign reconciliation data inside a repeatable-read, read-only snapshot. */
export async function reconcilePostgres(client, {
  pageSize = 500,
  legacyProjectionSha256,
} = {}) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 5000) throw new Error("Invalid page size.");
  let transactionOpen = false;
  const statements = [];
  const query = async (sql, params) => {
    statements.push(sql.trim());
    return client.query(sql, params);
  };
  const scopedClient = { query };
  try {
    await query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    transactionOpen = true;
    const mode = await query("SHOW transaction_read_only");
    if (mode.rows?.[0]?.transaction_read_only !== "on") throw new Error("PostgreSQL transaction is not read only.");

    await verifyIdentityAndMembership(scopedClient, READER_ROLE, { login: true });
    await verifyIdentityAndMembership(scopedClient, PROJECTION_OWNER, { login: false });
    const catalogExecuteAudit = await verifyExecutePrivileges(scopedClient, [READER_ROLE, PROJECTION_OWNER]);
    await verifyProjectionView(scopedClient, legacyProjectionSha256);

    for (const spec of campaignQueries) {
      const table = spec.key;
      await verifyTablePrivileges(scopedClient, table, spec.columns);
      if (table === "campaign_details") await verifySelectPolicies(scopedClient, table, READER_ROLE);
    }
    // A dedicated no-login projection owner reads only the legacy source for its view.
    await verifyTablePrivileges(scopedClient, "shared_campaign_records", ["id", "record", "updated_at"], PROJECTION_OWNER);
    await verifySelectPolicies(scopedClient, "shared_campaign_records", PROJECTION_OWNER);

    for (const spec of relationQueries) {
      await verifyTablePrivileges(scopedClient, spec.table, spec.columns);
      await verifySelectPolicies(scopedClient, spec.table, READER_ROLE);
      for (const extra of spec.extraTables ?? []) {
        await verifyTablePrivileges(scopedClient, extra.table, extra.columns);
        await verifySelectPolicies(scopedClient, extra.table, READER_ROLE);
      }
    }

    const sourceResults = await Promise.all(campaignQueries.map((spec) => readTable(scopedClient, spec, pageSize)));
    const relationCounts = {};
    for (const spec of relationQueries) {
      relationCounts[spec.label] = await readRelationCounts(scopedClient, spec.table, spec.grouped, pageSize);
    }

    await query("COMMIT");
    transactionOpen = false;
    assertOnlyReadStatements(statements);
    return {
      legacyRows: sourceResults[0].rows.map(legacyProjectionToRow),
      versionedRows: sourceResults[1].rows,
      totals: {
        shared_campaign_records: sourceResults[0].total,
        campaign_details: sourceResults[1].total,
      },
      relationCounts,
      securityAudit: { effectivePgCatalogExecute: catalogExecuteAudit },
    };
  } catch (error) {
    if (transactionOpen) {
      try { await query("ROLLBACK"); } catch { /* preserve original failure */ }
    }
    assertOnlyReadStatements(statements);
    throw error;
  }
}

export async function runPostgresReconciliation({ Pool, connectionString, pageSize = 500, legacyProjectionSha256 }) {
  if (!connectionString) throw new Error("DATABASE_URL is required for PostgreSQL reconciliation.");
  if (!/^[a-f0-9]{64}$/i.test(legacyProjectionSha256 ?? "")) {
    throw new Error("A reviewed RECONCILIATION_LEGACY_VIEW_SHA256 is required before connecting.");
  }
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 1000,
    statement_timeout: 60000,
    application_name: "campaign-reconciliation-read-only",
  });
  let client;
  try {
    client = await pool.connect();
    return await reconcilePostgres(client, { pageSize, legacyProjectionSha256 });
  } finally {
    client?.release();
    await pool.end();
  }
}
