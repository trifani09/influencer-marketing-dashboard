# Campaign Field Mapping Proposal

This document describes candidate mappings only. It does not transform or write data. Preserve original values in the reconciliation export and require manual review where a safe conversion is not possible.

| Legacy `shared_campaign_records.record` | Versioned `campaign_details` | Proposal |
|---|---|---|
| `id` (row key) | `campaign_id` | Preserve the exact string ID. Do not generate a replacement ID or merge rows with different IDs. Check foreign keys and legacy creator references before any future action. |
| `name` | `name` | Direct copy if non-empty and within destination limit; otherwise manual review. |
| `brand` | `brand` | Direct copy as private campaign data. Public display requires a separate explicit approval. |
| `goal` | `objective` | Direct semantic mapping if present and valid. The old editor’s goal choices include awareness, launch, engagement, conversions, and content creation. Preserve unexpected values and flag them for review rather than coercing. |
| `start` | `registration_start`, `starts_at` | No automatic mapping. Legacy values are free-form display strings (for example, “Dec 01” or “Belum dijadwalkan”), with no guaranteed year, timezone, or indication whether this is the registration or execution start. ISO date/time with an explicit offset can be proposed for registration start only if the record’s meaning is independently confirmed. |
| `end` | `registration_deadline`, `ends_at` | No automatic mapping for the same ambiguity. Confirm whether it means registration deadline or campaign end and confirm timezone/year before mapping. |
| `status` | `status` | Candidate mappings: `Draft → draft`; `Active → in_progress`; `Completed → completed`; `Cancelled → cancelled`; `Registration Closed → registration_closed`; `In Progress → in_progress`. Legacy `Planned` does not identify whether registration is upcoming, open, or merely planned; mark `manual_review`. Unknown spellings/case variants also require review. These are registration/lifecycle states, not publication permission. All imported campaigns should remain unpublished until explicitly reviewed and published. |
| `budget` | `budget` | Direct decimal mapping only if numeric, non-negative, and within destination precision. Preserve currency context; the legacy UI labels this USD, but JSON has no reliable currency field. Confirm currency before adopting. |
| `spent` | `campaign_expenses` / finance ledger | Not a safe direct mapping. It is an editable aggregate number without expense dates, references, vendor, or transaction detail. Preserve it in the legacy record; do not fabricate expense rows. Decide whether to retain as a historical display-only balance, reconcile against accounting records, or leave outside the ledger. |
| `color` | No equivalent campaign field | UI presentation metadata. Keep in legacy data or map only if a future approved UI field exists; do not overload `category` or `cover_url`. |
| `description`, `category`, `cover_url`, `platforms`, `requirements` | Same-named versioned columns (where present) | The current legacy Dashboard `Campaign` type does not store these fields. Versioned values must not be overwritten with defaults from legacy records. Public `requirements` need a separately curated summary; never publish the arbitrary JSONB object. |
| legacy creator `campaignIds` references | applications/assignments | Not equivalent. Legacy references may represent manual inclusion rather than an application/approved assignment. Inspect them without exposing creator PII and manually decide whether they are historical links, assignments, or stale references. Do not synthesize applications or assignments. |

## Classification rules for the report

- **Exact match:** Same campaign ID and all directly mappable populated values match after harmless normalization; no ambiguous dates, unsupported status, or unresolved spend value.
- **Near match:** Same ID, direct fields align, and only a documented normalization difference remains (for example, whitespace or equivalent numeric formatting). Never use this category to hide a date/status semantic mismatch.
- **Legacy only / Versioned only:** ID exists in only one source. A legacy-only record with application/finance references in the versioned schema is not expected; investigate schema/data consistency.
- **Conflicting fields:** Same ID but one or more directly mappable fields differ.
- **Invalid or ambiguous data:** Date is malformed/partial, status is unsupported, numeric value violates target constraints, or field meaning cannot be safely determined.
- **Requires manual review:** Any campaign with conflicts, ambiguous dates/status, unresolved spend, dangling creator references, or dependent records that could be affected by a future mapping.

A campaign can meet multiple conditions; the final generated report should keep a primary classification and list all issue reasons rather than discard secondary flags.

## Phase 3 database result

No database access token was available, so no campaign IDs or actual field conflicts can be listed. This means “unknown,” not zero conflicts. The reconciliation report records the exact access check and minimum access needed. Once a short-lived authorized read session is supplied, rerun the GET-only generator and append observed conflicts here without changing or mapping any values.
