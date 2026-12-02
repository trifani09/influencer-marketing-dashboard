# Analytics and reporting API

Apply the Phase 7 migrations in order after Phase 6. They add reporting functions, source indexes, a recognized-cost view, and a table for future measured performance. The existing dashboard summary endpoint retains its Phase 1–6 contract. The new functions read actual PostgreSQL records at request time. No cache, new environment variables, or background service is required.

## API routes

All routes below are GET requests under `/api/v1` and require the existing Supabase bearer token.

| Route | Response |
| --- | --- |
| `/dashboard/analytics` | Overall platform analytics. |
| `/dashboard/campaigns`, `/creators`, `/applications`, `/deliverables`, `/financial` under dashboard | Corresponding metric section. |
| `/dashboard/trends` | Platform time series. |
| `/campaigns/:id/analytics` | Campaign details, application funnel, slot occupancy, participation, deliverables, and financials. |
| `/campaigns/:id/analytics/funnel`, `/deliverables`, `/trends` | Campaign funnel, deliverable metrics, or time series. |
| `/creator/analytics` or `/creators/:id/analytics` | Own creator report or admin-selected creator report. Append `/campaigns` for participating campaigns or `/deliverables` for delivery performance. |
| `/reports/platform`, `/reports/financial`, `/reports/campaigns/:id`, `/reports/creators/:id` | Platform, financial, campaign, or creator report. Append `/export` to download it. |

For example, `GET /campaigns/<id>/analytics/trends?from=2026-12-01&to=2026-12-08&interval=week` can return:

```json
{"data":[{"period":"2026-11-30","metric":"applications_submitted","currency":null,"count":4,"amount":null}],"meta":{"from":"2026-12-01","to":"2026-12-08","interval":"week","timezone":"Asia/Jakarta"}}
```

Finance reporting includes currency totals and a page of campaign-level budget, spending, fees, expense categories, payment progress, and liabilities. Creator reports include fee-level balances and payment history with private payment fields excluded. Use the existing Phase 5 campaign finance endpoints for individual expense, fee, and payment records.

## Filters and dates

- Date windows use Asia/Jakarta local midnight, inclusive `from` and exclusive `to`. Supply both as `YYYY-MM-DD` for a custom range. The supported presets are `today`, `last7`, `last30`, `last90`, `this_month`, `last_month`, and `this_year`. Last-N includes today. Trends default to the last 30 days and accept `interval=day|week|month`. Weeks start Monday. Empty buckets are omitted, and windows are limited to 366 days.
- In reports the date window filters application submission time, creator Auth registration time, and assignment creation time. Deliverable metrics follow that assignment cohort. Campaign counts, campaign slot occupancy, and finance balances remain current snapshots. Use trends for movements in a given period.
- Select a campaign by path or `campaign_id`, and a creator by path or `creator_user_id`. `campaign_status` filters campaign-based admin metrics by the stored status. `platform` matches campaign target platforms, application social account snapshots, and deliverable platform at their respective levels. `application_status` applies to application metrics and `deliverable_status` to deliverable metrics. `currency` applies to financial rows.
- Platform reports exclude archived campaigns. A specific campaign can still be reported after archive. `page` and `limit` paginate participation and application history and the campaign finance breakdown. Global counts and balances are independent of the page.

## Metric definitions

- Campaigns are counted by status. A published registration window starts at its recorded opening time. An elapsed window counts as closed even if the stored status still says open. A future window counts as scheduled.
- Registered creators have creator profiles and an Auth registration record. Verified creators have a verified profile. Active creators have an executing assignment. Participating creators have an assignment outside completed or cancelled. Each creator count uses distinct creator IDs where assignments are involved.
- Status counts count application rows. The unique creator count deduplicates their IDs. Approval and rejection rates divide current decisions by current approved, completed, or rejected rows. Application-to-approval conversion divides applications ever approved by applications submitted, including applications whose approval was later reversed. Average review duration measures submission to the first recorded approval or rejection. Campaign views are unavailable and omitted from conversion calculations.
- Selected creators and occupied slots reflect approved or completed applications. Available slots are capacity minus occupied slots, or null for unlimited campaigns. Deliverable completion is approved tasks divided by tracked tasks. Submitted tasks await review. Progress also reports pending tasks, revisions, and overdue work. On-time rate compares each task's first submission with its current recorded deadline. Revision count counts revision review decisions.
- Allocation is approved fees plus recognized expenses. Spending is recognized expenses plus paid creator transactions. Outstanding fees are approved fees minus paid amounts. Remaining budget is budget minus spending and utilization is spending divided by budget. Totals are grouped by currency and use decimal strings. A null or zero denominator returns null where a percentage would be undefined.
- Trends use recorded campaign creation, creator Auth registration, application submission, application approval events, submission approval reviews, recognized expenses, and paid transaction dates. Earlier campaign creations without a reliable recorded insertion event stay unknown. Spending trends reflect the currently recognized ledger. Cancelled expenses are excluded.
- Reach, impressions, clicks, engagement and conversions require an actual provider or reviewed manual measurement. The measurement table records campaign, optional submission, metric, value, source, external reference and measurement time. This phase adds no ingestion and does not infer these metrics from follower counts or social profile data.

## Exports, access, and performance

`/export?format=csv` emits a UTF-8 CSV attachment with metric and value columns, with formula-like text neutralized. `/export?format=excel` emits an Excel-compatible SpreadsheetML XML attachment with string cells. Both use the same report authorization and scope as JSON. The Excel format works without a new Vercel dependency.

Platform, campaign, trends, and financial reporting require the existing admin role. Creators can read or export only their own creator report. The SQL report runs with the caller's permissions. Existing application, execution, and finance RLS remains in force, with the same restricted projection for personal finances. Reports omit internal notes and file paths. The future measurement table is admin-readable and has no client write permission.

Counts, rates, grouping, and date bucketing run in PostgreSQL. Indexes support creation dates, owner and campaign lookup, approvals, reviews, and paid dates. Reports avoid sending raw application or task data to Node for aggregation. The local integration suite exercises a 5,000-row application cohort, but hosted latency and query plans still need staging checks with representative data.
