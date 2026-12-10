# Campaign Migration Risks

## Local-storage migration behavior

In `frontend/src/App.tsx`, `loadSharedCampaigns` checks a per-user local-storage marker named `creatorly-campaigns-migrated:<user-id>`. Before reading the database, it parses the local campaign array, validates its legacy shape, filters out sample IDs, rewrites other IDs with a user-specific `legacy-...` prefix, and upserts rows to `shared_campaign_records` with `ignoreDuplicates: true`. On success it sets the marker and removes the original local-storage key. It then reads `shared_campaign_records` for the Dashboard.

That means this browser migration is an import path, not merely a cache. The database reconciliation cannot see campaigns still held only in a user’s browser. The code also marks the user as migrated and removes the local key after the upsert completes; a later switch to the Versioned API must not assume all browser-local records have reached `campaign_details`.

## Detecting pending local data

Before changing the Dashboard workflow, add a separate read-only diagnostic to a future approved implementation that:

1. Reads the legacy local-storage key and migration marker without changing either.
2. Validates the stored array and records count, IDs, and field-level checksums in a user-visible export or local diagnostic. Do not upload personal or sensitive values without consent.
3. Compares each local ID (after the existing user-scoped ID rule) to `shared_campaign_records` and `campaign_details` IDs.
4. Reports malformed JSON, invalid records, local-only rows, duplicate IDs, and conflicts separately.
5. Does not set the migration marker, remove keys, or call an upsert.

The current browser migration can lose the only convenient copy if the key is removed after import and the later versioned transition fails to preserve a legacy-only record or maps it incorrectly. `ignoreDuplicates: true` also means a differing local record with the same ID is silently not written; the current flow then removes the source local key once the upsert succeeds. This deserves a diagnostic/export and an explicit conflict report before changing that mechanism.

## Preserving pending records

For a future approved cutover, first create a downloadable local backup or retain the original local key and marker until server-side reconciliation has succeeded and an operator has reviewed the outcome. Do not automatically import local data into `campaign_details`. Present local-only and conflicting records for manual resolution; preserve the legacy local data until the user/operator acknowledges the resolution. This phase does not alter that mechanism.

## Other risks

- The dashboard legacy campaign editor writes dates as arbitrary strings and edits `spent` directly. Versioned dates require timestamps with timezone semantics; finance requires ledger entries rather than an aggregate `spent` value.
- Legacy `Planned` has no unique mapping to versioned registration status. Publication must be separately reviewed; no legacy state should implicitly publish a campaign.
- Versioned campaign IDs also key applications, assignments, finance, notifications, and analytics. Replacing IDs or recreating rows can orphan or misassociate those records.
- Reconciliation requires complete read access to both sources and dependent tables. RLS failures, pagination limits, or missing relations must be recorded as “unknown,” not zero.
- A data report is not a migration plan approval. Conflicts and local-only data must be resolved before switching the Dashboard write path.

## Phase 3 access result

No authenticated reconciliation token or database connection string is available in the workspace/process environment. The local Supabase URL and anon key are not sufficient to bypass RLS. No database request was made. To obtain complete results, an authorized operator must inject a short-lived admin session token into the script process environment; the generator issues GET requests only, but the token itself may grant broader access and should be revoked after the report. Do not use a service-role key or place the token in source files, command-line arguments, shell history, or report output.
