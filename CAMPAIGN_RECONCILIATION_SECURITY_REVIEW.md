# Campaign Reconciliation PostgreSQL Security Review

## Scope and status

This review covers the local PostgreSQL adapter, its mock tests, repository migrations, and an unexecuted provisioning draft. **No production connection was made and no SQL, role, policy, grant, view, migration, or data change was executed.** A checked-in migration is evidence of repository intent only; it is not evidence that production has applied it.

The adapter now uses a dedicated legacy projection view and stops if its metadata or reviewed definition fingerprint differs. It also stops on role memberships, custom-schema `EXECUTE` access, unexpected or filtered RLS policies, missing per-column grants, direct legacy JSONB access, and incomplete reads.

## Role identity and membership

At transaction start the adapter checks `session_user` and `current_user` are exactly `campaign_recon_reader`, and checks the role attributes `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, and `LOGIN`. It separately checks that `campaign_recon_projection_owner` is `NOLOGIN` with the same restrictive attributes.

It queries `pg_auth_members` using a recursive CTE beginning at each role and follows memberships transitively. Any direct or indirect membership causes an abort. This prevents `SET ROLE` through a granted membership; `NOINHERIT` is not treated as sufficient. The adapter issues no `SET ROLE` statement.

## EXECUTE privilege audit

The adapter checks effective EXECUTE access for every function in the catalog for both roles. `has_function_privilege(role_oid, function_oid, 'EXECUTE')` includes privileges granted directly, through membership, and to `PUBLIC`. Membership is independently rejected first. Any executable function outside `pg_catalog` is a hard failure, including one available only through `PUBLIC`. The list of effective `pg_catalog` functions is returned as security audit metadata; only the exact allowlisted identities below are called by adapter SQL.

The adapter invokes only a small `pg_catalog` allowlist. `campaign_recon_reader` needs exact identities for `count()`, `current_database()`, `has_column_privilege(name, oid, smallint, text)`, `has_database_privilege(name, name, text)`, `has_function_privilege(oid, oid, text)`, `has_schema_privilege(name, oid, text)`, `has_table_privilege(name, oid, text)`, `pg_get_function_identity_arguments(oid)`, and `pg_get_viewdef(oid, boolean)`. The no-login projection owner needs `jsonb_object_field_text(jsonb, text)` for the approved JSON extraction in the view. The adapter fails if an expected identity is absent or not executable. It does not call application RPC functions.

For RLS, the adapter inspects policy dependencies in `pg_depend`. It accepts only bool-true constant expression trees and rejects policy expressions that reference functions. The view definition is fingerprinted and compared to an operator-supplied, independently reviewed SHA-256 value. The legacy projection's JSON extraction uses the allowlisted PostgreSQL JSONB operator implementation. The function audit is intentionally strict: common default `PUBLIC EXECUTE` grants on application functions may block the run. Do not revoke function access broadly to make the audit pass; inspect each function and preserve application grants in a separately reviewed change.

The privilege-audit query itself relies on PostgreSQL catalog helper functions in `pg_catalog`, particularly `has_function_privilege`; these are included in the required allowlist. No production grants have been observed in this phase. The actual effective ACL results are unknown until a separately approved connection.

## RLS policy validation

For each RLS-protected table the adapter reads catalog policy metadata (`pg_policy`): policy command, permissive/restrictive mode, target role OIDs, expression tree, and function dependencies. It rejects policies targeted to `PUBLIC`; requires every policy applicable to the reader to target that role alone; and accepts only policies whose expression tree is a bool `CONST true`. It checks permissive and restrictive policies. Since no memberships are allowed, policies targeted to other named roles do not apply to this session.

The expression check is a structural check of PostgreSQL's internal bool-constant node, combined with command/mode/role-OID checks and function-dependency inspection. Unknown node formats fail closed. PostgreSQL's `pg_node_tree` representation is internal and can vary by server release, so compatibility must be verified against the production PostgreSQL major version before any approved run. The adapter is not a general SQL expression evaluator.

The provisioning draft creates policies only `TO campaign_recon_reader` on the required source tables; it never creates a policy `TO PUBLIC`. The legacy base-table policy is instead scoped to the no-login `campaign_recon_projection_owner`; the reader has access to the view only. Existing PUBLIC policies are not dropped automatically. If one applies, the adapter aborts and an owner must review its impact before any separate change.

## Legacy JSONB projection

The old query selected all of `shared_campaign_records.record`. That is removed. The adapter now selects only the dedicated view's fields: campaign ID, legacy name, brand, goal, budget, display spending, start, end, status, and `updated_at`. The complete JSONB value is not selected by the reconciliation role or returned to the report.

The proposed view is owned by `campaign_recon_projection_owner`, a `NOLOGIN`, non-owner, non-superuser role with no memberships. It receives only the source columns needed by the view and an explicit all-rows SELECT policy on the legacy source. The view uses default owner-rights behavior and `security_barrier=true`; its owner therefore needs source-table privileges and is subject to source RLS as that owner. The role receives no login, no membership, and no write privileges. `campaign_recon_reader` gets SELECT on the view and no SELECT on `shared_campaign_records`.

The adapter verifies the view owner, barrier option, ordered output column names/types, only the expected source relation/columns, and the SHA-256 fingerprint of `pg_get_viewdef`. It also checks that the reader lacks direct SELECT on the source JSONB column. The fingerprint must be reviewed out of band and supplied as `RECONCILIATION_LEGACY_VIEW_SHA256`; it is not a credential. Do not derive and trust the fingerprint from an unreviewed production view.

## Query and column access

Every query has fixed relation names and explicit projections. Before reading, the adapter checks SELECT for each required column and rejects additional SELECT column privileges on the inspected relation. It also checks table-level INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, schema/database CREATE, and database TEMP privileges. It never selects creator identifiers or personal fields.

Payment counts use only `campaign_creator_payments.fee_id` and `campaign_creator_fees.id,campaign_id`. Other relationship counts group by `campaign_id` and count rows. A missing privilege or incomplete page aborts the report; relationship permission failures are no longer downgraded to `unavailable` and returned as a seemingly complete reconciliation.

## Projection view design (review draft)

Proposed columns, in order:

| View column | Source expression | Type | Purpose |
|---|---|---|---|
| `campaign_id` | `shared_campaign_records.id` | `text` | ID matching |
| `legacy_name` | `record ->> 'name'` | `text` | direct field comparison |
| `legacy_brand` | `record ->> 'brand'` | `text` | direct field comparison |
| `legacy_goal` | `record ->> 'goal'` | `text` | objective mapping comparison |
| `legacy_budget` | `record ->> 'budget'` | `text` | numeric mapping comparison |
| `legacy_spent` | `record ->> 'spent'` | `text` | detect display value requiring review |
| `legacy_start` | `record ->> 'start'` | `text` | date comparison |
| `legacy_end` | `record ->> 'end'` | `text` | date comparison |
| `legacy_status` | `record ->> 'status'` | `text` | lifecycle comparison |
| `updated_at` | `shared_campaign_records.updated_at` | `timestamptz` | source audit context |

No other JSON keys are projected. View owner and RLS behavior are described above. The SQL draft is in [backend/scripts/campaign-reconciliation-provisioning-draft.sql](backend/scripts/campaign-reconciliation-provisioning-draft.sql) and is not executable as provided because it contains a database-name placeholder and an explicit review-only header.

## Schema inventory: repository facts vs production unknowns

Types and keys below are read from checked-in migration definitions. Only fields used by the query are listed. `RLS` and policy column describes those migration files, not live state.

| Relation | Required query columns and repository types | PK / FK evidence in repository | Repository RLS / policies / FORCE evidence | Production status |
|---|---|---|---|---|
| `shared_campaign_records` | `id text`, `record jsonb`, `updated_at timestamptz` | PK `id` | `ENABLE ROW LEVEL SECURITY`; policies: authenticated SELECT, INSERT, UPDATE. No FORCE statement in checked migrations. | Must verify live definition, RLS forced flag, policies and grants |
| `campaign_details` | `campaign_id text`, `name/brand/objective/description/category/cover_url/currency/status text`, `budget numeric`, `registration_start/registration_deadline/starts_at/ends_at timestamptz`, `platforms text[]` | PK `campaign_id`; FK to legacy `id` | `ENABLE ROW LEVEL SECURITY`; SELECT policies `noor_open_campaigns` (anon/authenticated) and `noor_admin_campaigns` (authenticated). No FORCE statement in checked migrations. | Must verify all columns, RLS forced flag, policy set and grants |
| `campaign_applications` | `campaign_id text` | PK `id uuid`; FK campaign to `campaign_details`, creator to `auth.users` | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_read_applications`. No FORCE statement in checked migrations. | Must verify live |
| `campaign_assignments` | `campaign_id text` | PK `id uuid`; FK application to applications, campaign to details, creator to `auth.users` | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_assignment_read`. No FORCE statement in checked migrations. | Migration is dated 2026-12-09; verify whether applied and live |
| `campaign_expenses` | `campaign_id text` | PK `id uuid`; FK campaign to details | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_admin_read_expenses`. No FORCE statement in checked migrations. | Table is introduced by 2026-12-03 migration; later columns/changes are dated 2026-12-12 and may not exist as of 2026-12-10 |
| `campaign_creator_fees` | `id uuid`, `campaign_id text` | PK `id`; FKs campaign/application/creator | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_finance_admin_read` created by finance migration. No FORCE statement in checked migrations. | Migration dated 2026-12-12, after current date; existence is unverified and must not be assumed |
| `campaign_creator_payments` | `fee_id uuid` | PK `id uuid`; FK `fee_id` to creator fees | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_finance_admin_read`. No FORCE statement in checked migrations. | Migration dated 2026-12-12, after current date; existence is unverified |
| `campaign_financial_history` | `campaign_id text` | PK `id bigint`; FK campaign to details | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_finance_admin_read`. No FORCE statement in checked migrations. | Migration dated 2026-12-12, after current date; existence is unverified |
| `campaign_performance_measurements` | `campaign_id text` | PK `id uuid`; FK campaign to details | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_admin_measurements`. No FORCE statement in checked migrations. | Migration dated 2026-12-18, after current date; existence is unverified |
| `notification_events` | `campaign_id text` nullable | PK `id uuid`; nullable FK campaign to details; recipient FK is not selected | `ENABLE ROW LEVEL SECURITY`; SELECT policy `noor_admin_notification_events`. No FORCE statement in checked migrations. | Migration dated 2026-12-15, after current date; existence is unverified |
| `campaign_reconciliation_legacy_projection` | 10 output columns listed above | View; no PK/FK constraint | Views do not support table RLS; source RLS applies as its dedicated view owner | Proposed only; not created |

The local migrations establish intended columns, PK/FK relationships, and policies where listed. They do not establish live migration history, column types after later ALTERs, RLS `FORCE`, grants to `PUBLIC`, function ACLs, view definitions, database role memberships, or production policy predicates. The 2026-12-12, 2026-12-15, and 2026-12-18 migration files are future-dated relative to this review date (2026-12-10), so related tables must be treated as unverified.

## Remaining production gate

Before connection, a project owner/DBA must verify the live schema and RLS state, resolve effective user-function EXECUTE grants without disrupting app roles, provision reviewed least-privilege roles/view/policies, and independently inspect and fingerprint the projection definition. The adapter is designed to abort until those checks pass. This review does not authorize or perform those operations.
