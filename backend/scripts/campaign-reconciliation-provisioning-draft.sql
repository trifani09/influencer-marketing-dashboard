-- REVIEW DRAFT ONLY. DO NOT EXECUTE.
-- This file provisions production roles, grants, policies, and a view if executed.
-- No production schema, migration history, role ACL, or policy catalog was inspected
-- when this draft was prepared. Replace the database-name placeholder only after
-- separately verifying the production database and schema. Provisioning needs its
-- own approval and change window. Do not paste passwords into this file.

-- Preflight expected table/column names and current RLS flags before any DDL.
-- Stop and review if this returns no rows, unexpected rows, or false flags.
SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity,
       array_agg(a.attname ORDER BY a.attnum) AS present_columns
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_attribute a ON a.attrelid = c.oid
  AND a.attnum > 0 AND NOT a.attisdropped
WHERE n.nspname = 'public'
  AND c.relname = ANY (ARRAY[
    'shared_campaign_records', 'campaign_details', 'campaign_applications',
    'campaign_assignments', 'campaign_expenses', 'campaign_creator_fees',
    'campaign_creator_payments', 'campaign_financial_history',
    'campaign_performance_measurements', 'notification_events'
  ])
GROUP BY n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
ORDER BY c.relname;

-- Required exact production identifiers and migration state must be confirmed first.
-- New roles only. If either role already exists, stop and inspect its owner, ACLs,
-- memberships, attributes, and dependencies; do not blindly ALTER an existing role.
CREATE ROLE campaign_recon_reader
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
CREATE ROLE campaign_recon_projection_owner
  NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;

-- Inspect effective function execution after the roles exist. The role check includes
-- rights inherited from PUBLIC. Do not automatically revoke privileges.
SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS identity_arguments,
       r.rolname AS checked_role,
       has_function_privilege(r.oid, p.oid, 'EXECUTE') AS effective_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
CROSS JOIN pg_roles r
WHERE r.rolname = ANY (ARRAY['campaign_recon_reader', 'campaign_recon_projection_owner'])
  AND n.nspname <> 'pg_catalog'
  AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
ORDER BY r.rolname, n.nspname, p.proname;

-- The adapter rejects any effective non-pg_catalog EXECUTE privilege for its two
-- roles. If this query returns application functions because PUBLIC can execute
-- them, this draft intentionally does not revoke them. Resolve that separately
-- while preserving the Dashboard/API roles' effective grants.

GRANT CONNECT ON DATABASE <VERIFIED_DATABASE_NAME> TO campaign_recon_reader;
GRANT USAGE ON SCHEMA public TO campaign_recon_reader, campaign_recon_projection_owner;

-- Set the reader password out of band using the approved Supabase/DBA secret path.
-- Do not set a password in this file. Confirm no direct or transitive memberships
-- exist for either role before continuing; the adapter rejects any membership.

-- The projection owner can read only the source columns needed to build the view.
GRANT SELECT (id, record, updated_at)
  ON TABLE public.shared_campaign_records TO campaign_recon_projection_owner;
CREATE POLICY campaign_recon_projection_owner_select
  ON public.shared_campaign_records
  FOR SELECT TO campaign_recon_projection_owner
  USING (true);

-- Do not grant the reader SELECT on shared_campaign_records or its JSONB record.
CREATE VIEW public.campaign_reconciliation_legacy_projection
  WITH (security_barrier = true) AS
SELECT id AS campaign_id,
       record OPERATOR(pg_catalog.->>) 'name' AS legacy_name,
       record OPERATOR(pg_catalog.->>) 'brand' AS legacy_brand,
       record OPERATOR(pg_catalog.->>) 'goal' AS legacy_goal,
       record OPERATOR(pg_catalog.->>) 'budget' AS legacy_budget,
       record OPERATOR(pg_catalog.->>) 'spent' AS legacy_spent,
       record OPERATOR(pg_catalog.->>) 'start' AS legacy_start,
       record OPERATOR(pg_catalog.->>) 'end' AS legacy_end,
       record OPERATOR(pg_catalog.->>) 'status' AS legacy_status,
       updated_at
FROM public.shared_campaign_records;
ALTER VIEW public.campaign_reconciliation_legacy_projection
  OWNER TO campaign_recon_projection_owner;
REVOKE ALL ON TABLE public.campaign_reconciliation_legacy_projection
  FROM PUBLIC, anon, authenticated;
GRANT SELECT (campaign_id, legacy_name, legacy_brand, legacy_goal,
  legacy_budget, legacy_spent, legacy_start, legacy_end, legacy_status, updated_at)
  ON TABLE public.campaign_reconciliation_legacy_projection TO campaign_recon_reader;

-- Campaign details are read using exactly the adapter's projection.
GRANT SELECT (campaign_id, name, brand, objective, budget, currency, status,
  registration_start, registration_deadline, starts_at, ends_at, description,
  category, cover_url, platforms)
  ON TABLE public.campaign_details TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_details FOR SELECT TO campaign_recon_reader USING (true);

-- Only aggregation/join columns are granted for relationship reconciliation.
GRANT SELECT (campaign_id) ON TABLE public.campaign_applications TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_applications FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (campaign_id) ON TABLE public.campaign_assignments TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_assignments FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (campaign_id) ON TABLE public.campaign_expenses TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_expenses FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (id, campaign_id) ON TABLE public.campaign_creator_fees TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_creator_fees FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (fee_id) ON TABLE public.campaign_creator_payments TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_creator_payments FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (campaign_id) ON TABLE public.campaign_financial_history TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_financial_history FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (campaign_id) ON TABLE public.campaign_performance_measurements TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.campaign_performance_measurements FOR SELECT TO campaign_recon_reader USING (true);

GRANT SELECT (campaign_id) ON TABLE public.notification_events TO campaign_recon_reader;
CREATE POLICY campaign_recon_reader_select
  ON public.notification_events FOR SELECT TO campaign_recon_reader USING (true);

-- No DML, TRUNCATE, REFERENCES, TRIGGER, sequence, function, schema CREATE,
-- database CREATE, TEMP, ownership, BYPASSRLS, or membership grant is intended.
-- The adapter checks effective grants, per-column SELECT, role membership,
-- applicable policies, view ownership/options/columns/dependencies, and view hash.
-- Review and test this draft on the actual PostgreSQL major version before approval.
