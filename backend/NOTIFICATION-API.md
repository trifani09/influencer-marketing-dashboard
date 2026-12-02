# Notifications and activity

Apply the following migrations after Phase 5:

1. `20261215_notifications_and_activity.sql` adds the private inbox, user preferences, queue, separate activity log, and RLS.
2. `20261216_notification_workflow_events.sql` attaches transactional event capture to existing domain tables.
3. `20261217_notification_delivery.sql` adds deadline scanning, batch delivery, and admin processing and retry functions.

Earlier activity and audit tables are kept. Notifications begin with events captured after migration. The deadline scanner also checks currently eligible registrations and deliverables.

## API

Use the existing Supabase bearer token and JSON request bodies. Lists support `page` and `limit`.

| Method and route under `/api/v1` | Behavior |
| --- | --- |
| GET /notifications | Own inbox. Filter with `filter=inbox\|unread\|archived` and optional `type`. |
| GET /notifications/:id | Read a single notification, including archived records. |
| GET /notifications/unread-count | Count unread, unarchived own notifications. |
| PATCH /notifications/:id/read | Set the read timestamp. Repeating the operation preserves the original read time. |
| PATCH /notifications/read-all | Mark all own active notifications as read. |
| DELETE /notifications/:id | Archive without deleting history. |
| GET, PATCH /notification-preferences | Get or update own category overrides and the in-app channel. |
| GET /admin/notification-events | Inspect queue state. Filter by `state` or `event_type`. |
| POST /admin/notification-events/process | Scan deadlines and process a batch. Optional `{"batch_size":100}`. |
| POST /admin/notification-events/:id/retry | Requeue a failed event for the next worker run. |
| GET /admin/activity | Read the operational log. Filter by `action`, `campaign_id`, `entity_type`, or `entity_id`. |

For example, update preferences with:

```json
{"categories":{"campaign":false,"deliverable":true},"in_app":true}
```

Categories are `campaign`, `application`, `assignment`, `deliverable`, `financial`, and `system`. Omitted keys retain their existing values, with new preferences enabled by default. Changes apply at processing time. Essential events can bypass both category and channel opt-outs. No account or security event producer is added in this phase.

The unread count returns `{"data":{"unread":3}}`. Inbox rows contain `type`, `title`, `message`, `entity_type`, `entity_id`, optional `destination`, metadata, and read and archive timestamps. Use the entity reference to resolve destinations when integrating the frontend.

## Event mapping

| Event | Recipient |
| --- | --- |
| Campaign published, registration opened or reopened | Creators with profiles. |
| Registration closed, campaign updated, cancelled, completed, archived, or other campaign status change | Admins and non-rejected, non-withdrawn applicants. |
| Application submitted | Admins. |
| Application status changed, including approvals, rejections and waitlisting | Application owner. |
| Assignment created or updated, all deliverables approved, assignment completed or cancelled | Assigned creator. |
| Deliverable assigned or updated, within 24 hours of deadline, or overdue | Assigned creator. Reminder eligibility is rechecked at delivery. |
| Content submitted | Admins. |
| Submission approved, revision requested, or submission rejected | Submitting creator. Retrieve feedback from the existing execution API. |
| Agreed fee approved or adjusted, payment recorded, changed, or completed | Fee owner while authorized to see the approved fee. An initially paid record emits a completion notification. |

Business transactions write the activity and outbox rows atomically. Rolled-back operations produce no event. Retries of delivery reuse the persisted event ID. Scheduled notifications deduplicate by registration window or task deadline. A failed delivery rolls back inserts for that event and records a failure code. Manual retry and concurrent workers use the same unique per-event recipient key.

The activity log captures actor ID, role, action, entity, time, and selected status changes. It excludes internal notes, feedback, payment amounts and file paths. The IP field is available for a future trusted source and is currently unset.

Inbox and preferences are owner-only even for admins. Administrative queue and activity reads are admin-only. Writes go through role-checked database functions. The worker never copies financial notes or amounts to an inbox.

## Running delivery

For automatic delivery, enable Supabase Cron and apply `supabase/cutover/schedule_notification_delivery.sql` as a database operator. It processes up to 100 events every five minutes. Without that setup, an admin must call the process endpoint or run the worker from the SQL editor. A delivered event means its recipients were evaluated, including events filtered out by preferences.

The backend uses the existing `SUPABASE_URL` and `SUPABASE_ANON_KEY`. No new environment variables or external providers are required. Email, SMS, push, Realtime publication, and retention cleanup are outside this phase. Verify hosted Cron and Vercel routing in staging before rollout.
