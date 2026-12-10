# PostgreSQL Read-Only Reconciliation Access

This guide describes a future, separately approved PostgreSQL reconciliation. **No production connection or SQL provisioning has been performed.** Provisioning changes production authorization and requires a separate approval.

## Required roles and access model

- `campaign_recon_reader`: exact login role used by `DATABASE_URL`; `LOGIN`, `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, `NOBYPASSRLS`. It must have no direct or indirect role memberships. It gets only required column SELECT on versioned and relationship relations plus SELECT on the approved projection view. It gets no SELECT on `shared_campaign_records`.
- `campaign_recon_projection_owner`: dedicated `NOLOGIN`, non-superuser, non-owner of source tables, no memberships. It gets only `shared_campaign_records(id, record, updated_at)` and owns the projection view. RLS on the source must explicitly allow this role's read. The entire JSONB value is available only to this trusted no-login owner while the view extracts approved scalar keys.
- Neither role receives custom function EXECUTE, DML, TRUNCATE, REFERENCES, TRIGGER, sequence, database/schema CREATE, TEMP, or source-table ownership privileges.

The adapter checks role membership transitively through `pg_auth_members`; `NOINHERIT` alone is insufficient because membership can allow `SET ROLE`. It requires RLS policies to target the named role only, rejects `PUBLIC` policies, and structurally checks every applicable permissive and restrictive policy. Unknown policy tree formats and function-dependent policy expressions abort the run.

The adapter audits effective EXECUTE rights (including `PUBLIC`) for both roles. It rejects effective execution on non-`pg_catalog` functions and allows only the exact `pg_catalog` function identities used by its catalog checks and the JSON projection. This may fail because existing app functions are executable by `PUBLIC`; do not revoke broad function grants to make it pass. Review impact and preserve application role access separately.

## Legacy projection view

The adapter selects from `public.campaign_reconciliation_legacy_projection`, never directly from `shared_campaign_records.record`. The view outputs only campaign ID, name, brand, goal, budget, spent display value, start, end, status, and `updated_at`. It uses owner-rights behavior with `security_barrier=true`; its dedicated no-login owner has only the base columns and a role-specific RLS policy. The reader has SELECT on the view only, no base relation SELECT, and no membership in the view-owner role.

The adapter verifies the view owner, options, output names/types, source relation/column dependencies, absence of direct reader access to `record`, and the SHA-256 fingerprint of `pg_get_viewdef`. An owner must independently inspect the view definition and provide its reviewed hash; the adapter does not trust an unreviewed production definition.

The unexecuted DDL proposal is [campaign-reconciliation-provisioning-draft.sql](backend/scripts/campaign-reconciliation-provisioning-draft.sql). Its database-name placeholder must be replaced after the owner verifies the project. The draft is not a runnable migration and must not be executed as part of this phase.

## Verify repository intent against production

Before provisioning, compare live schema and migration history with [CAMPAIGN_RECONCILIATION_SECURITY_REVIEW.md](CAMPAIGN_RECONCILIATION_SECURITY_REVIEW.md). That file distinguishes checked-in migration facts from unknown production state. In particular, checked-in migrations dated 2026-12-12, 2026-12-15, and 2026-12-18 are future-dated relative to 2026-12-10. Do not assume their tables or policies exist in production.

Verify in the approved DBA process:

- All required tables/columns and types; primary/foreign keys; relation owners.
- `relrowsecurity`, `relforcerowsecurity`, every applicable SELECT policy, and existing grants.
- Direct/transitive role memberships and all effective EXECUTE privileges from role and `PUBLIC`.
- Projection view canonical definition, owner/options/dependencies, then independently compute and review its SHA-256 fingerprint.
- No additional SELECT columns are available to either role beyond the adapter's explicit lists.

The adapter fails if a required table, column, policy, role property, function privilege, projection property, count, or page cannot be verified. It does not return partial relationship counts as a complete report.

## Local configuration after provisioning and approval

Create ignored `backend/.env.local` with owner-only permissions. Do not commit, print, or share it. Example values below are placeholders only:

```dotenv
DATABASE_URL=postgresql://campaign_recon_reader:<URL-ENCODED-PASSWORD>@<VERIFIED-SUPABASE-POOLER-HOST>:<PORT>/<DATABASE>?sslmode=require
RECONCILIATION_MODE=postgres
RECONCILIATION_PROJECT_LABEL=<non-secret-project-label>
RECONCILIATION_LEGACY_VIEW_SHA256=<independently-reviewed-view-hash>
```

Set the connection password through the approved secret path, never in this document or a shell command. Confirm `.env.local` is ignored with `git check-ignore -v backend/.env.local`.

Only after a separate approval and successful schema/ACL review should an operator run:

```sh
node --env-file=backend/.env.local backend/scripts/campaign-reconciliation.mjs
```

The script uses `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`, exact counts, and validated pagination. Failure produces no reconciliation counts. The report is business data and should be access-controlled.

## Files and checks

- Adapter: `backend/scripts/campaign-reconciliation-postgres.mjs`.
- Mocks: `backend/scripts/campaign-reconciliation-postgres.test.mjs`.
- DDL proposal, not executed: `backend/scripts/campaign-reconciliation-provisioning-draft.sql`.
- Inventory/security review: `CAMPAIGN_RECONCILIATION_SECURITY_REVIEW.md`.

The tests use mocks only. They do not connect to PostgreSQL or execute provisioning SQL.
