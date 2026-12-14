# Legacy Campaign Mirror Strategy

**Status:** Design only. The mirror is not stopped or modified.

## Current state and why the mirror exists

`campaign_details.campaign_id` has a foreign key to `shared_campaign_records.id` in the campaign foundation migration. The current `noor_write_campaign` create operation therefore generates an ID, inserts a minimal legacy JSONB draft row, then inserts the authoritative versioned `campaign_details` row in one transaction. This preserves the parent-row/FK relationship and gives older Dashboard code a record to see for campaigns created through Versioned API.

The mirror row contains only an initial stub (`name`, `brand`, `goal`, default budget/spent/dates/status/color). Later versioned edits and lifecycle actions update `campaign_details`; they do not synchronize the legacy JSONB record. The mirror is therefore not a maintained replica and can become stale.

## Current consumers and writes

### Dashboard frontend

`frontend/src/App.tsx` still loads `shared_campaign_records` in `loadSharedCampaigns`, creates and updates records through `persistCampaign`, and feeds list, summary cards, campaign detail, and campaign selection for influencer assignment from that state. The Phase 2 localStorage flow reads the local campaign key, backs it up, waits for export/import confirmation, then uses direct legacy reads/inserts to reconcile local data. It intentionally retains the local key and backup. These paths must remain protected until local data and database reconciliation are approved.

Campaign assignment writes are stored in `shared_creator_records.record.campaignIds`; they are a separate legacy relationship consumer and cannot be retired by stopping the campaign mirror alone. Example seed migration `20261127000200_zhanglimei_example_campaign.sql` also inserts/updates/deletes specific legacy records and creator JSONB as a one-time seed operation; it is not a runtime mirror.

### Backend/schema consumers

- `campaign_details.campaign_id` references the legacy campaign row, so the row is currently a required anchor.
- `noor_write_campaign` creates the anchor only on Versioned API campaign creation.
- `20261203_campaign_reporting_and_applications.sql` backfills campaign_details from legacy rows with `ON CONFLICT DO NOTHING`; it keeps legacy display dates/spending in JSONB.
- RLS cutover migration applies admin-only policies to the legacy campaign and creator tables.
- Application, assignment, finance, notification and analytics records reference `campaign_details`, not the JSONB mirror.

The checked-in runtime search found no other frontend campaign table consumers beyond `App.tsx`; backend versioned reads/writes use `campaign_details`. This does not prove no external scripts, deployed older frontend versions, or operator workflows use the legacy table.

## Risks of stopping the mirror now

- Removing the legacy insert while the FK remains would make campaign creation fail.
- Dropping or changing the FK without a verified data plan could orphan or detach existing legacy records.
- Existing Dashboard versions continue to read/write the JSONB table, causing the UI to miss Versioned API campaigns or display stale records.
- Old direct legacy writes can diverge from `campaign_details`; there is no ongoing synchronization trigger.
- The Phase 2 localStorage import remains dependent on legacy rows and is not yet cleared for retirement because reconciliation was not run with production access.
- Existing numeric/legacy IDs, campaign references in creator JSONB, and campaigns with applications/assignments/finance data could be damaged by re-keying or deleting mirror rows.

## Recommended single-source strategy

Treat `campaign_details` as the operational source of truth only after these controlled steps:

1. Complete and approve production campaign reconciliation, including IDs, field conflicts, relationships, and local browser-pending data. No report with unavailable counts qualifies.
2. Migrate Dashboard list/detail/create/edit/archive/registration operations to backend Versioned APIs. Remove direct campaign table writes only in the coordinated FE release; keep Phase 2 localStorage source/export intact until its pending data has been handled under an approved method.
3. Keep creating the minimal legacy anchor through the backend while the FK is present. Mark it as a compatibility artifact in operational docs; never treat it as authoritative or synchronize edits implicitly.
4. Prevent old Dashboard clients from writing campaign data after the new UI is verified. Choose a controlled compatibility window and a protection mechanism; do not allow silent dual writers.
5. Verify all application/assignment/finance and other references resolve to the same campaign IDs. Preserve IDs.
6. In a later, separately approved database change, decide whether to retain the legacy table indefinitely, remove the FK and backend stub write, or replace the relationship with a durable canonical ID table. Preview exact impact first and retain legacy records/exports according to approved retention rules.

Do not add bidirectional sync: it would create two competing writers and unresolved conflict rules. Do not stop the mirror until the database dependency and all live legacy consumers have been resolved.

## Proposed future compatibility behavior

- Existing routes remain stable during FE migration; the new FE uses only Versioned API reads/writes for campaign management.
- Backend create remains transactional and may continue making a minimal legacy anchor while required by the FK.
- Legacy fields are not updated from versioned edits. Any old screen still reading the legacy table must be retired, blocked from campaign edits, or explicitly labeled stale before the switch.
- Campaign ID remains unchanged across both systems. Archive is soft through `archived_at`; it is not mirror deletion.
- Keep localStorage backup/export and pending records until their reconciliation and resolution are approved. Do not set a completed marker merely because the API create call returned success.

## Backward compatibility, risks, and BE needs

- Backend needs a reviewed migration design to remove or replace the FK before mirror creation can stop.
- Backend and operations need a way to identify/version old FE clients and define write freeze/retirement timing.
- Full production RLS, FK, migration history, and record counts have not been verified in this workspace. Do not infer production state from checked-in migrations.
- Decide if the long-term model retains a compatibility anchor table or allows `campaign_details` to own the primary identifier. This affects foreign keys and historical records and needs explicit approval.
