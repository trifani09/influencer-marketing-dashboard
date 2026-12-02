# Campaign finance API

Apply the three Phase 5 migrations in timestamp order after Phase 4. The schema extends the existing campaign expense table in place and preserves legacy expense IDs, payment references, and settlement dates. Earlier expense rows are treated as approved ledger records. The editable legacy campaign JSONB spending field is excluded from reports.

Send the existing Supabase bearer token. Use JSON with **decimal strings** for budgets and amounts, such as `"125.50"`. All calculations use PostgreSQL decimal values. Responses from finance routes return monetary amounts as strings. Currency codes use three uppercase letters. Campaign reports keep currencies separate and do not apply exchange rates. New records use the campaign currency. Currency changes are blocked once the campaign has fee or expense records.

| Method and route under `/api/v1` | Behavior |
| --- | --- |
| GET, PATCH /campaigns/:id/budget | Admin reads the budget report or updates the campaign budget and currency. |
| GET /campaigns/:id/financial-summary | Admin allocation, spending, remaining budget, expenses by category, payment progression, and outstanding liabilities. |
| GET, POST /campaigns/:id/creator-fees | Admin list or create draft fees. List supports status and creator filters and includes outstanding and payment progress per fee. |
| GET, PATCH /campaigns/:id/creator-fees/:feeId | Admin reads, approves, adjusts or cancels a fee. |
| GET, POST /campaigns/:id/expenses | Admin list or create draft expenses. |
| GET, PATCH /campaigns/:id/expenses/:expenseId | Admin reads, edits a draft, approves or cancels an expense. |
| GET, POST /campaigns/:id/payments | Admin lists or records full or partial payments. Payments are linked to the campaign and creator through their fee. |
| GET, PATCH /campaigns/:id/payments/:paymentId | Admin reads a payment or changes a pending payment to paid or cancelled. |
| GET /campaigns/:id/financial-history | Admin audit log. Filter by `record_type` and `record_id` for a payment or other record's history. |
| GET /creator/finances | Signed-in user receives their own approved fees and a restricted payment projection. |

List routes accept `page` and `limit`. Expense and payment lists accept `status`. Fee and payment lists accept `creator_user_id`. The existing dashboard summary incorporates the new ledger while preserving its response shape.

## Example workflow

Set a budget with `PATCH /campaigns/:id/budget`:

```json
{"budget":"1500.00","currency":"USD","reason":"Approved campaign budget"}
```

Create an agreed fee with `POST /campaigns/:id/creator-fees`. The approved or completed application supplies campaign and creator IDs. The backend links its assignment when it exists. Optional `sow_option_id` and `deliverable_id` must belong to that application or assignment. Proposed rates are never automatically copied into approved fees.

```json
{"application_id":"<application-uuid>","deliverable_id":"<deliverable-uuid>","amount":"350.00","description":"Agreed content production fee"}
```

Approve through the fee PATCH with `{"status":"approved","reason":"Signed SOW"}`. Use separate fees for separate components. Approved amount changes and cancellation require reasons. An adjusted fee cannot fall below its reserved or paid amount.

Create a draft expense:

```json
{"category":"production","description":"Studio rental","amount":"100.00","expense_date":"2026-12-02","vendor":"Studio","document_path":"<admin-uuid>/<file-uuid>.pdf"}
```

Approve with `{"status":"approved"}`. Cancel with `{"status":"cancelled","reason":"Duplicate invoice"}`. To correct an approved expense, cancel it and submit a replacement. New creator fee costs belong in the creator fee workflow. This avoids duplicating the same costs as expenses.

Record a partial payment with `POST /campaigns/:id/payments`:

```json
{"fee_id":"<fee-uuid>","amount":"150.00","payment_reference":"BANK-123","payment_date":"2026-12-02","payment_method":"bank_transfer","status":"paid"}
```

Payment records start as `pending` or `paid`. Pending records reserve the amount and can move to `paid` or `cancelled`. Cancellation requires a reason. Paid records remain immutable through this API. The API records payments made externally and initiates no transfers. For receipts and payment proof, upload to the existing private `noor-execution-v1` bucket using an authenticated admin-owned path and attach it as `document_path`. Documents accept JPEG, PNG, WebP, or PDF up to 10 MiB. Creator financial responses exclude internal notes, payment proof and other creator data.

## Totals

| Metric | Rule |
| --- | --- |
| Allocated | Approved agreed fees plus recognized approved expenses. |
| Actual spending | Recognized approved expenses plus paid creator transactions. A fee itself is a commitment. |
| Remaining budget | Budget minus actual spending. Null when no budget is set. |
| Outstanding creator payments | Approved agreed fees minus paid creator transactions. Pending payments reserve payable capacity and do not lower outstanding liabilities. |
| Budget status | Over budget if allocated exceeds the budget. Otherwise not allocated when allocation is zero, partially allocated below the budget or when budget is unset, and fully allocated when matched. |

For new expenses, approval recognizes the cost. Legacy expense rows are recognized at their original settlement timestamp. Legacy costs with a different currency are shown under `other_currency_expenses` and remain outside campaign-currency calculations. The figures represent operational tracking and do not reconcile against bank statements.

Example report for a USD 1,500 budget, USD 350 approved creator fee, USD 100 approved expense, and USD 150 creator payment:

```json
{"data":{"currency":"USD","budget":"1500.00","allocated":"450.00","actual_spending":"250.00","remaining_budget":"1250.00","outstanding_creator_payments":"200.00","budget_status":"partially_allocated"}}
```

## Security and rollout

RLS exposes raw financial tables and audit to admins. Creator reads use a narrowly scoped SQL function that derives ownership from the authenticated user. Direct client writes are disabled. Finance commands validate admin role and serialize changes on the campaign row to prevent concurrent overpayment. Ledger triggers record actor, timestamp, previous and new values, and any supplied reason. Earlier financial edits cannot be reconstructed.

`SUPABASE_URL` and `SUPABASE_ANON_KEY` are the existing server requirements. No new variables are needed. Staging should verify hosted PostgREST, Vercel routing and Storage transfers. Refunds and reversals of paid transfers, bank reconciliation, and a payment gateway are outside this phase.
