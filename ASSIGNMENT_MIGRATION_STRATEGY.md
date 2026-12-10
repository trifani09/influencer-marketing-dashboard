# Assignment Migration Strategy

**Status:** Design only. No data was inspected or changed.

## Current state

### Legacy relationship

The Dashboard stores legacy creator records in `shared_creator_records`. Their `record` JSONB may contain `campaignIds`, and the Dashboard’s `creatorIsInCampaign` helper treats those IDs as influencer/campaign assignments. `assignCreatorToCampaign` updates that JSONB through the legacy creator persistence path. The relationship is an array of campaign IDs, not an assignment row: it has no application ID, assignment ID, status history, assignment timestamps, deliverables, or review evidence.

### Versioned relationship

The creator application workflow stores applications in `campaign_applications`, keyed by `campaign_id` and `creator_user_id`, with status and submission time. Creator ownership and duplicate/application workflow rules are enforced by database functions and RLS.

The execution workflow stores `campaign_assignments`. Each assignment requires a unique `application_id`, with `campaign_id`, `creator_user_id`, status, dates, and timestamps. `noor_save_assignment` is Admin-only and requires the linked application to be approved. Assignment update transitions are validated. Execution deliverables, submissions, files and reviews then hang from the assignment. Thus legacy `campaignIds` do not have a safe one-to-one conversion to the versioned model.

Current API contracts include `GET /api/v1/campaigns/:id/assignments`, `GET /api/v1/assignments`, `POST /api/v1/assignments` with `application_id`, and Admin `PATCH /api/v1/assignments/:id`. There is no API operation for creating an assignment without an application, and the schema requires one.

## Problems

- A legacy campaign ID may be a manually assigned relationship, an old list marker, or stale data; it does not prove an application was submitted or approved.
- Legacy creator IDs may be numeric dashboard IDs or social-profile records rather than Supabase Auth user UUIDs. A safe mapping to `creator_user_id` cannot be assumed.
- Converting a legacy relationship into an application or assignment would fabricate selection/approval history and may trigger notifications, deliverables, finance or analytics semantics incorrectly.
- The execution schema/application uniqueness constraints prevent duplicate modern assignments, but do not represent a no-application historical assignment.
- There is no checked-in table that preserves the full history of changes to JSONB `campaignIds`; current state alone cannot reconstruct when or why a legacy link was added/removed.

## Recommended transition

### 1. Preserve both models without mutation

Keep legacy `campaignIds` as read-only historical references during transition. Do not create applications or assignments from them automatically. Do not remove array elements or delete creator records. Use the reconciliation report to inventory IDs and detect dangling campaign references, but avoid including creator PII in general reports.

### 2. Show legacy assignments separately

During a transition, the Admin UI can display a clearly labeled **Legacy assignment** indicator by matching the legacy creator record’s `campaignIds` to campaign IDs. Keep it distinct from versioned assignments, which should be read from `/api/v1/campaigns/:id/assignments` and include their actual versioned status. Do not merge counts or present a legacy marker as “approved,” “in progress,” or completed.

This requires an approved backend read contract for safely resolving legacy creator-to-campaign references, or a temporary admin-only legacy read that is already authorized. Avoid fetching broad creator JSONB through the public API.

### 3. Handle assignment without an application

Default recommendation: preserve it as legacy history and require an Admin to decide whether a real application exists. If the creator has an approved application, create a versioned assignment using that application’s actual ID. If none exists, do not fabricate one. Product/operations must choose between:

- keeping the legacy assignment as a read-only historical record indefinitely; or
- approving a separate “manual assignment” model with explicit creator identity, actor/reason, audit history, authorization, and behavior for deliverables/finance/analytics.

The second option requires backend and schema design; it is not supported by current `campaign_assignments` API or schema.

### 4. Preserve history

Keep the source legacy row and an immutable export/reconciliation record until the owner approves disposition. Modern assignments keep their current status and `updated_at`; the checked-in schema has no dedicated assignment-status-history table. `platform_activity` captures some assignment events, but the trigger does not record every lifecycle transition, so it is not a complete status history. Deliverables, submissions and reviews remain in their existing tables. Never synthesize history timestamps or statuses from the current `campaignIds` array. For any manually resolved legacy item, capture the reviewer and decision in an approved audit mechanism before any later retirement.

### 5. Define retirement criteria

Do not retire legacy assignment display until all are true:

1. Every legacy `campaignIds` reference has been classified and reviewed.
2. Each reference is linked to a verified approved application/assignment, explicitly retained as historical-only, or covered by an approved manual-assignment model.
3. Admins have verified campaign/creator counts and active work in the versioned UI.
4. The Dashboard no longer writes `campaignIds` for new relationships.
5. Required historical access/export and retention are approved.
6. A rollback/restore procedure has been reviewed.

Only then should a separate approved deprecation change hide the legacy indicator. Physical deletion is not required by this strategy.

## Suggested read/write contracts

- New formal assignment: existing `POST /api/v1/assignments` with an approved `application_id`; Admin-only; backend derives creator and campaign from the application, validates eligibility, creates one assignment, and seeds selected deliverables.
- Modern assignment list/detail/update: existing execution API and its owner/Admin RLS.
- Legacy relationship read: new Admin-only projection or report returning opaque legacy creator identifier, campaign ID, and reference classification only. Keep personal creator fields excluded.
- No write contract for legacy `campaignIds` should be used after the approved Dashboard switch. No current endpoint accepts a safe manual assignment without an application.

## Backward compatibility, risks, and BE needs

- Keep legacy arrays readable while old Dashboard versions or exports depend on them. Do not add a dual-write that can drift.
- Current versioned assignment creation only accepts approved application IDs. Supporting manual assignments would require a distinct audited backend model, not a nullable `application_id` shortcut.
- Legacy rows do not carry enough identity/history to guarantee matching. Reconciliation requires admin review, and a database read token is not currently available in this workspace.
- Backend must design the legacy-reference projection, manual assignment decision (if desired), and retirement audit/report before Dashboard FE can replace the old assignment flow.
