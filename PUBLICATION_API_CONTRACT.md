# Publication API Contract — Design Proposal

**Status:** Design only. No backend code or database changes are included.

## Current state

`campaign_details.status` currently carries the campaign lifecycle: `draft`, `registration_open`, `registration_closed`, `in_progress`, `completed`, or `cancelled`. In `backend/campaign-api.mjs`, `POST /api/v1/campaigns/:id/publish` invokes `noor_write_campaign(..., 'publish', ...)`; the SQL function opens registration and sets `status='registration_open'`. `pause` and `close` both set `registration_closed`. The schema has no publication status, public-brand approval, or curated public requirements-summary field. The raw `requirements` field is JSONB.

As a result, current `publish` cannot be used to mean “show on Noor”: it changes registration eligibility. The existing public campaign RLS policy also reveals only campaigns in the currently open registration window, so it cannot implement published Coming Soon and Closed discovery.

## Proposed independent status model

| Publication status | Meaning |
|---|---|
| `draft` | Admin is preparing or revising a campaign; hidden publicly. |
| `published` | Admin approved public discovery. Registration lifecycle is unchanged. |
| `unpublished` | Previously or otherwise published campaign is intentionally hidden; lifecycle is unchanged. |
| `archived` | Terminal management state; hidden publicly. Back it with the existing `archived_at` archive behavior and expose an effective `archived` publication status. Do not permit unarchive unless a separate workflow is approved. |

| Registration lifecycle | Meaning |
|---|---|
| `planned` | Registration has not opened. |
| `registration_open` | Applications can be accepted within the configured time window. |
| `registration_paused` | Temporarily not accepting applications; can be resumed by an explicit transition. |
| `registration_closed` | Registration is complete and will not reopen through resume. |
| `in_progress` | Campaign execution has started. |
| `completed` | Campaign execution completed. |
| `cancelled` | Campaign ended without completion. |

Publication actions must not update registration lifecycle. Registration actions must not update publication. `archived` hides the campaign but does not erase or rewrite either history.

The current database status constraint lacks `planned` and `registration_paused`. Backend and schema work will be required before the proposed complete lifecycle can be implemented. This document does not prescribe SQL for that change.

## Proposed endpoints

All responses follow the current envelope: success uses `data`; errors use `error.code` and `error.message`. All management endpoints require a Supabase bearer token and an Admin role. The backend must verify the session and enforce the role in its database command/RPC; frontend route hiding is not authorization.

### Save draft / create

`POST /api/v1/campaigns` creates a campaign in `draft` publication state and `planned` registration lifecycle. It must not open registration or make the campaign public.

```json
{
  "name": "Spring launch",
  "brand": "Example brand",
  "objective": "Product launch",
  "description": "Publicly approved campaign description",
  "category": "Beauty",
  "cover_url": "https://cdn.example.test/cover.jpg",
  "currency": "IDR",
  "registration_start": "2027-03-01T00:00:00+07:00",
  "registration_deadline": "2027-03-20T23:59:00+07:00",
  "starts_at": "2027-04-01T00:00:00+07:00",
  "ends_at": "2027-04-30T23:59:00+07:00",
  "platforms": ["instagram", "tiktok"],
  "requirements": {"private_admin_data": "never returned publicly"}
}
```

The existing create API requires `name`, `brand`, `objective`; its other accepted fields are listed in `backend/campaign-api.mjs`. The proposed `publication_status` and registration default need backend/schema implementation. Successful creation returns `201` and the campaign `data`.

### Save changes while remaining draft

`PATCH /api/v1/campaigns/:id` updates editable campaign fields. It does not implicitly publish, unpublish, archive, or change registration lifecycle. For an already published campaign, edit behavior should preserve publication state while requiring explicit publication review if public fields changed; the backend must define which field changes require a re-approval. A draft-save action must never set registration to open.

### Publish / unpublish

`POST /api/v1/campaigns/:id/publication`:

```json
{"action":"publish"}
```

or

```json
{"action":"unpublish"}
```

Publish sets publication to `published`, subject to validation of required public content. It does **not** change registration. Unpublish sets publication to `unpublished`, hides public detail/list responses immediately, and does **not** close or otherwise change registration. Re-publishing an unpublished campaign requires the normal public-content validation again.

The existing `POST /campaigns/:id/publish` must keep its current registration-opening semantics until a coordinated deprecation/versioning plan exists. Do not silently repurpose it.

### Public brand approval and requirements summary

`PATCH /api/v1/campaigns/:id/public-content`:

```json
{
  "brand_public": true,
  "requirements_summary": "Creators should publish one short-form video and tag the brand."
}
```

`brand_public` is an explicit Admin decision. If true, the public projection may return the campaign brand; otherwise `brand` is null. `requirements_summary` is separately authored, bounded plain text, and does not derive from or expose raw `requirements` JSONB. `null` clears the public summary. Updates to these fields must not alter publication or registration status. Publication validation should require the approved public content appropriate for the campaign.

### Archive

Keep `DELETE /api/v1/campaigns/:id` as the existing Admin archive command. It sets `archived_at`; the public API must return no result for archived campaigns. Archive is not a publication action and must not physically delete rows or their applications/assignments/financial history.

### Registration lifecycle

The existing `POST /api/v1/campaigns/:id/:action` currently handles registration and campaign lifecycle, but `publish` is ambiguous. For the target contract, add a clearly named route such as `POST /api/v1/campaigns/:id/registration-actions`:

```json
{"action":"open"}
```

Allowed actions should be explicitly documented and validated: `open`, `pause`, `resume`, `close`, `start`, `complete`, and `cancel`, with a transition table enforced by the database command. Opening requires valid registration dates and an eligible campaign. Pause/resume must remain distinct from permanent close. No registration action changes publication.

Until a versioned replacement is implemented, preserve the existing action route semantics. Current actions do not support `planned`, `registration_paused`, or a distinct resume operation; `pause` and `close` currently collapse to `registration_closed`.

## Public read contract

`GET /api/v1/public/campaigns` and `GET /api/v1/public/campaigns/:id` are anonymous. They return only an allowlisted projection:

```json
{
  "id": "campaign-id",
  "title": "Spring launch",
  "description": "Public campaign description",
  "image_url": "https://cdn.example.test/cover.jpg",
  "category": "Beauty",
  "brand": null,
  "platforms": ["instagram", "tiktok"],
  "requirements_summary": "One short-form video.",
  "registration_start": "2027-03-01T00:00:00+07:00",
  "registration_deadline": "2027-03-20T23:59:00+07:00",
  "starts_at": "2027-04-01T00:00:00+07:00",
  "ends_at": "2027-04-30T23:59:00+07:00",
  "publication_status": "published",
  "registration_status": "planned",
  "application_available": false
}
```

Never return `budget`, `brief`, `terms`, `requirements` JSONB, internal notes, private client fields, finance, or creator/application data. `brand` is present only when approved. Public visibility is `published AND archived_at IS NULL`; list/detail include Coming Soon and Closed campaigns. Application availability is computed from lifecycle plus the registration window and is checked again by application submission. Draft, unpublished, and archived campaigns return no public result. Public status labels should be derived from the registration lifecycle/window, not stored by Noor.

## Validation, errors, compatibility

- `401` missing/invalid session on Admin endpoints; `403` non-Admin; `404` unknown/archived ID; `409` invalid lifecycle/publication transition or failed publication prerequisites; `422` invalid fields, dates, status or payload; `429` existing write limiter; `502/503` database/configuration failures.
- Timestamps require ISO 8601 with explicit offsets; validate start/deadline/end ordering server-side.
- Reject unknown request fields. Public content has length/type limits and URL validation. Never accept an Admin role assertion from the client.
- Keep `/api/v1/campaigns` current behavior during transition. Do not change `publish` to a new meaning in place.
- Current public campaign policy exposes only active registration rows. Supporting published Coming Soon/Closed discovery requires a coordinated public query/projection and RLS/grant review. Do not expose raw table columns or JSONB through direct PostgREST.

## Risks and BE implementation needs

1. Add publication state and curated public fields, lifecycle values/transitions, and role-checked RPCs only after approved SQL review.
2. Separate publication commands from registration commands without breaking callers of current routes.
3. Add public projected list/detail endpoints and restrict direct campaign SELECT paths so private columns are unavailable to anon and non-admin users.
4. Define re-approval behavior when a published campaign’s public content changes.
5. Resolve archive/unarchive policy and whether archived is a stored status or the effective state from `archived_at`.
6. Keep the legacy mirror behavior unchanged until the mirror strategy is approved.
