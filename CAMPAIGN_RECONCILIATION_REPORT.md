# Campaign Reconciliation Report

## Execution status

**Database reconciliation is not yet run.** The workspace contains Supabase URL and public-key configuration, but no authenticated read-only/admin access token or `DATABASE_URL` was available in the process environment. The checked-in credentials are not displayed or copied here. Anonymous access is not sufficient to audit all legacy and versioned records because RLS restricts reads. No database request was made.

The generator is [backend/scripts/campaign-reconciliation.mjs](backend/scripts/campaign-reconciliation.mjs). It supports Supabase REST `GET` and a dedicated PostgreSQL `campaign_recon_reader` connection. PostgreSQL mode uses a read-only repeatable-read transaction and writes a Markdown report without creator personal data, credentials, or raw source records. Neither mode has been run against production for this preparation.

Example, after supplying approved credentials in the execution environment:

```sh
SUPABASE_URL=... SUPABASE_ANON_KEY=... SUPABASE_RECONCILIATION_TOKEN=... \
  node backend/scripts/campaign-reconciliation.mjs
```

Use a time-limited token from an authorized admin account. Do not paste it into this repository, a shell history, or a report. The script’s relationship checks request identifiers/counts only. If an API table is unavailable or permission is denied, its status must be recorded as unavailable, not interpreted as zero.

## Counts

| Source / class | Count |
|---|---:|
| `shared_campaign_records` | Not available; database access not configured |
| `campaign_details` | Not available; database access not configured |
| Exact match | Not available |
| Near match | Not available |
| Legacy only | Not available |
| Versioned only | Not available |
| Conflicting fields | Not available |
| Invalid or ambiguous data | Not available |
| Requires manual review | Not available |

## Field audit scope

The generator matches campaign IDs and compares the direct fields `name`, `brand`, legacy `goal` to versioned `objective`, `budget`, and recognized legacy status mappings. It flags display-only `spent` as not directly reconcilable to the expense ledger. It treats natural-language or partial legacy dates as ambiguous and does not infer year, timezone, or date meaning.

For each versioned campaign it also attempts counts for applications, assignments, expenses, creator fees, financial history, performance measurements, and notification events. It emits no application or creator identifiers. Review the generated report’s relationship errors; missing table access is not proof that a campaign has no dependent records.

The script is a first-pass report generator. It cannot determine semantic equivalence of campaign copy, resolve conflicts, or map creator assignments stored as references inside legacy JSONB. Those cases require the manual checks documented in [CAMPAIGN_FIELD_MAPPING.md](CAMPAIGN_FIELD_MAPPING.md).

## Status

No data has been imported, changed, deleted, archived, or cut over. This report is insufficient to approve a Dashboard migration until it is generated against the complete production dataset and all inaccessible relationship checks are resolved.

## Phase 3 access check (2026-12-09)

The local environment files contain the project URL and public anon key, but no reconciliation token. The process environment also has no token or database connection string. No request was made. The earlier example showing token assignments inline is superseded: do not place a bearer token in a command line or shell history.

For a future run, an authorized operator should inject `SUPABASE_RECONCILIATION_TOKEN` through a secure temporary process environment, then run `node --env-file=backend/.env backend/scripts/campaign-reconciliation.mjs`. Use a short-lived admin session because current RLS only permits complete campaign reads to admins; the script itself sends GET requests only, but the token can have broader privileges. Revoke it after use. Never use a service-role key. Counts and conflicts remain unavailable until this run succeeds.

## Phase 6 access preparation

The PostgreSQL method is documented in [READ_ONLY_RECONCILIATION_ACCESS.md](READ_ONLY_RECONCILIATION_ACCESS.md). The adapter uses `pg`, requires `DATABASE_URL` plus an explicit `RECONCILIATION_MODE=postgres`, verifies `campaign_recon_reader`, read-only transaction mode, and inspected-table permissions, and checks exact counts and complete pagination. Local mock tests do not connect to a database. No role or RLS policy was provisioned, no production connection was attempted, and counts remain unavailable. The owner/operator must verify the live schema and grants and provision the reader role before a separately approved production run.
