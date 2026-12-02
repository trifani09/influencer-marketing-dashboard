# Creator and application API

Apply the four Phase 2 migrations in timestamp order after Phase 1. Review them on staging first. They retain the legacy tables and IDs and extend the existing application table. No new authentication service or Vercel configuration is required.

| Migration | Impact |
| --- | --- |
| `20261204_creator_application_workflow.sql` | Adds creator profiles, multiple social accounts, dynamic form questions, SOW options, application answers, selections, attachments, portfolio files, and private review notes. Adds selected account and fee fields to the Phase 1 application table. |
| `20261205_creator_private_uploads.sql` | Creates the private `noor-private-v2` bucket and bounds its object policies. The repository declares no existing bucket. Existing bucket rules continue to apply to their own objects. |
| `20261206_creator_application_commands.sql` | Adds guarded profile, social account, and admin form configuration functions. |
| `20261207_application_submission.sql` | Adds transactional submission, withdrawal, review decisions, application history and approval capacity checks. |

## Routes

Use the existing Supabase sign-up and sign-in, then send `Authorization: Bearer <access_token>` and `Content-Type: application/json` on writes.

| Method and path under `/api/v1` | Access and behavior |
| --- | --- |
| GET, PATCH /creator/profile | Own profile. The first PATCH creates it and requires `full_name` and `email`. |
| GET /creators | Admin creator directory. |
| GET, PATCH /creators/:userId | Admin access to a creator profile, including manual verification. |
| GET, POST /creator/profile/social-accounts | List or add own accounts. |
| PATCH, DELETE /creator/profile/social-accounts/:id | Update or retire an own account. |
| GET, POST /creators/:userId/social-accounts | Admin listing and creation. |
| PATCH, DELETE /creators/:userId/social-accounts/:id | Admin update, retirement and manual verification. |
| GET /campaigns/:campaignId/application-form | Authenticated creators can retrieve open campaign forms. Admins can also read unpublished forms. |
| PUT /campaigns/:campaignId/application-form | Admin replaces questions and SOW options together. Configuration is locked after the first application so existing answers retain their meaning. |
| POST /applications | Creator submits as pending. Campaign, account, answers, deadlines and attachments are validated in one transaction. |
| GET /applications | Creator sees own applications. Admin sees all. Supports `campaign_id`, `status`, `page`, and `limit`. |
| GET /applications/:id | Own application or admin. Returns answers, selected SOW, files and history. The notes relation is empty for creators. |
| POST /applications/:id/withdraw | Withdraw a pending, under-review or waitlisted application. |
| PATCH /applications/:id/status | Admin records a decision or an internal note. Send `status`, `note`, or both. |

## Example flow

1. Sign in with Supabase. Complete the profile with `PATCH /api/v1/creator/profile` and add a TikTok account with `POST /api/v1/creator/profile/social-accounts`.

   ```json
   {"full_name":"Ayu Putri","email":"ayu@example.com","whatsapp":"+628123456789","location":"Jakarta","niche":"Beauty","preferred_platforms":["tiktok"],"rate_card":{"currency":"IDR","video":850000},"portfolio_urls":["https://example.com/portfolio"]}
   ```

   ```json
   {"platform":"tiktok","username":"ayu.creates","profile_url":"https://www.tiktok.com/@ayu.creates","follower_count":16000,"engagement_rate":3.2}
   ```

   Account data returned by the existing TikTok or Instagram profile import can prefill these fields. Admins verify ownership manually and set `verified: true` using the admin account route. Editing platform, username, or profile URL clears verification unless an admin explicitly sets it in that request. Account metrics are self-reported unless separately reviewed.

2. Admin configures the form using PUT. The response data contains `campaign_questions` and `campaign_deliverable_options` with generated IDs.

   ```json
   {
     "questions":[{"kind":"short_text","title":"Pitch your concept","required":true,"display_order":1}],
     "options":[{"platform":"tiktok","description":"One TikTok video","quantity":1,"creator_fee":150,"currency":"USD","deadline":"2027-02-10T17:00:00+07:00"}]
   }
   ```

   Question kinds are `short_text`, `long_text`, `single_choice`, `multiple_choice`, `dropdown`, `number`, `date`, `url`, `file` and `image`. Choice questions use an `options` array of strings. Use `required`, `max_length`, `max_bytes`, and `mime_types` as appropriate. A multiple-choice answer is an array of option strings. Dates use YYYY-MM-DD. The creator reads the current configuration from GET after discovering an open campaign through the Phase 1 list.

3. Upload files with the Supabase Storage client under `<signed-in-user-uuid>/<random-uuid>.<extension>` using `upsert: false`. Attach the resulting path as `photo_path`, `portfolio_files`, an application file answer, or an item in `attachments`.

   ```ts
   const path = `${user.id}/${crypto.randomUUID()}.png`;
   const { error } = await supabase.storage.from("noor-private-v2")
     .upload(path, file, { contentType: "image/png", upsert: false });
   if (error) throw error;
   ```

   The bucket accepts JPEG, PNG, WebP and PDF up to 10 MiB. Attachment validation checks the stored object owner, MIME metadata and recorded size against the question restrictions. Images cannot use the PDF type. File byte inspection and malware scanning are outside this implementation. Download through authenticated Storage using `.download(path)` or short-lived signed URLs. Admins can read objects attached to records. The creator can read their own staged uploads.

4. Submit the answers and selected SOW IDs with `POST /api/v1/applications`.

   ```json
   {
     "campaign_id":"<campaign-id>",
     "social_account_id":"<account-uuid>",
     "answers":{"<question-uuid>":"A short tutorial video."},
     "deliverable_ids":["<deliverable-uuid>"],
     "attachments":[],
     "submitted_rate":150
   }
   ```

   HTTP 201 returns `{"data":{"id":"<application-uuid>","status":"pending", "...":"additional application fields"}}`. Subsequent submissions for the same creator and campaign return 409, including after withdrawal.

5. Admin retrieves the application and records a review with `PATCH /api/v1/applications/<application-uuid>/status`.

   ```json
   {"status":"approved","note":"Verified profile and reviewed the submitted concept."}
   ```

   Decisions can move pending, under-review or waitlisted applications into review, approval, rejection or waitlist. Approved applications can be completed. Review notes are visible only to admins. Each status change is recorded in the application's history.

## Authorization and verification

Own-profile, account, application, answer, file and history reads are enforced with RLS. Authenticated clients execute guarded database functions for writes. The functions check the verified identity and admin role internally so direct Supabase REST calls enforce the same permissions. Only dedicated withdrawal can change a creator's own application status. Admin approval respects campaign creator slots.

The PostgreSQL integration script applies the migrations in an isolated PGlite database with minimal Supabase Auth and Storage schema fixtures. Run `node backend/tests/phase2-postgres.mjs <path-to-pglite-dist-index.js>` from the repository root. Hosted sign-up, Storage upload/download and Vercel routing require a staging smoke test with real Supabase and Vercel services.

Phase 3 can add deliverable submissions and revisions, notifications and reminders, operational expense entry, resubmission approvals, form versioning, and orphaned-upload cleanup. The current dashboard has no creator-application screens wired to these endpoints.
