import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Run explicitly with the path to an installed @electric-sql/pglite dist/index.js.
const { PGlite } = await import(pathToFileURL(resolve(process.argv[2])).href);
const db = new PGlite();
const query = async (sql, params = []) => (await db.query(sql, params)).rows;
const admin = "10000000-0000-4000-8000-000000000001";
const creator = "10000000-0000-4000-8000-000000000002";
const other = "10000000-0000-4000-8000-000000000003";
const upload = `${creator}/20000000-0000-4000-8000-000000000001.png`;

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema storage;
    create table auth.users (id uuid primary key, created_at timestamptz not null default now());
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table storage.buckets (id text primary key, name text, public boolean,
      file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text, owner_id text, metadata jsonb);
    alter table storage.objects enable row level security;
    grant usage on schema auth, storage to anon, authenticated;
    grant select, insert, update, delete on storage.objects to authenticated;
  `);
  const migration = (name) => readFile(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url), "utf8");
  for (const name of [
    "20261127000000_shared_campaign_records", "20261127000100_shared_creator_records", "20261127000200_zhanglimei_example_campaign",
    "20261202_campaign_api_foundation", "20261203_campaign_reporting_and_applications",
    "20261204_creator_application_workflow", "20261205_creator_private_uploads",
    "20261206_creator_application_commands", "20261207_application_submission",
    "20261208_admin_application_management",
    "20261209_campaign_execution", "20261210_execution_storage", "20261211_execution_commands",
    "20261212_campaign_finance", "20261213_finance_commands", "20261214_finance_reporting",
    "20261215_notifications_and_activity", "20261216_notification_workflow_events", "20261217_notification_delivery",
    "20261218_analytics_sources", "20261219_analytics_reports", "20261220_analytics_trends",
    "20261221_backend_security_controls",
  ]) await db.exec(await migration(name));
  await query("insert into auth.users(id) values ($1), ($2), ($3)", [admin, creator, other]);
  await query("insert into public.user_roles values ($1, 'admin')", [admin]);
  await db.exec(await readFile(new URL("../../supabase/cutover/admin_only_shared_records.sql", import.meta.url), "utf8"));

  const signIn = async (id) => {
    await db.exec("reset role; set role authenticated");
    await query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  };
  await signIn(admin);
  const [campaign] = await query(`select * from public.noor_write_campaign(null, 'create',
    '{"name":"Launch","brand":"Noor","objective":"Awareness","platforms":["TikTok"],
      "registration_start":"2020-01-01","registration_deadline":"2090-01-01"}')`);
  const id = campaign.campaign_id;
  const definitions = [
    { kind: "short_text", title: "Idea", required: true },
    { kind: "long_text", title: "Details" },
    { kind: "single_choice", title: "Single", options: ["one"] },
    { kind: "multiple_choice", title: "Multiple", options: ["one", "two"] },
    { kind: "dropdown", title: "Dropdown", options: ["one"] },
    { kind: "number", title: "Reach" },
    { kind: "date", title: "Availability" },
    { kind: "url", title: "Link" },
    { kind: "file", title: "Attachment", mime_types: ["image/png"] },
    { kind: "image", title: "Screenshot", required: true, max_bytes: 200 },
  ];
  await query("select public.noor_configure_form($1, $2, $3)", [
    id, JSON.stringify(definitions),
    JSON.stringify([{ platform: "tiktok", description: "Video", quantity: 1, creator_fee: 100, currency: "USD", deadline: "2090-02-01" }]),
  ]);
  await query("select public.noor_write_campaign($1, 'publish', '{}')", [id]);
  await signIn(creator);
  assert.equal((await query("select * from public.campaign_details")).length, 1);
  assert.equal((await query("select * from public.shared_campaign_records")).length, 0);
  await query(`insert into storage.objects values ('noor-private-v2', $1, $2,
    '{"size":123,"mimetype":"image/png"}')`, [upload, creator]);
  await query("select public.noor_save_creator($1, $2)", [creator, {
    full_name: "Creator", email: "creator@example.com", photo_path: upload, portfolio_files: [upload],
  }]);
  await assert.rejects(query("select public.noor_save_creator($1, $2)", [creator, { verified: true }]), { code: "42501" });
  const [account] = await query("select * from public.noor_save_social_account($1, null, $2)", [
    creator, { platform: "tiktok", username: "@Creator", profile_url: "https://www.tiktok.com/@creator" },
  ]);
  const questions = await query("select * from public.campaign_questions where campaign_id = $1", [id]);
  const [deliverable] = await query("select * from public.campaign_deliverable_options where campaign_id = $1", [id]);
  const samples = {
    short_text: "My idea", long_text: "More details", single_choice: "one", multiple_choice: ["one", "two"],
    dropdown: "one", number: 100, date: "2027-01-20", url: "https://example.com", file: upload, image: upload,
  };
  const answers = Object.fromEntries(questions.map(({ id: key, kind }) => [key, samples[kind]]));
  const submit = (values) => query("select * from public.noor_submit_application($1,$2,$3,$4,$5,$6)",
    [id, account.id, values, [deliverable.id], [upload], 125]);
  await assert.rejects(submit({}), { code: "PT422" });
  assert.equal((await query("select * from public.campaign_applications")).length, 0);
  const [application] = await submit(answers);
  assert.equal(application.status, "pending");
  assert.equal((await query("select * from public.campaign_application_answers")).length, 10);
  await assert.rejects(submit(answers), { code: "PT409" });
  const review = () => query("select * from public.noor_application_transition($1,'review','approved','Private note')", [application.id]);
  await assert.rejects(review(), { code: "42501" });
  await assert.rejects(query("select public.noor_admin_applications(null,null,null,false,25,0)"), { code: "42501" });
  await signIn(other);
  assert.equal((await query("select * from public.campaign_applications")).length, 0);
  assert.equal((await query("select * from storage.objects")).length, 0);
  await assert.rejects(query("select public.noor_application_transition($1,'withdraw',null,null)", [application.id]), { code: "PT404" });
  await assert.rejects(submit(answers), { code: "PT422" });
  await signIn(admin);
  assert.equal((await query("select * from public.campaign_applications")).length, 1);
  for (const search of ["CREATOR", "creator@example.com", "@creator"]) {
    const rows = await query("select * from public.noor_admin_applications($1,'pending',$2,false,25,0)", [id, search]);
    assert.equal(rows[0].noor_admin_applications.id, application.id);
    assert.equal(rows[0].noor_admin_applications.creator.email, "creator@example.com");
  }
  assert.equal((await query("select * from public.noor_admin_applications($1,'rejected',null,true,25,0)", [id])).length, 0);
  assert.equal((await query("select * from storage.objects")).length, 1);
  await assert.rejects(query("select public.noor_configure_form($1,'[]','[]')", [id]), { code: "PT409" });
  const [decision] = await review();
  assert.equal(decision.status, "approved");
  assert.equal((await query("select * from public.campaign_application_notes")).length, 1);
  const [event] = await query("select * from public.campaign_application_status_history where status = 'approved'");
  assert.equal(event.previous_status, "pending");
  assert.equal(event.actor_user_id, admin);
  assert.ok(event.recorded_at);
  assert.equal((await query("select history_id from public.campaign_application_notes"))[0].history_id, event.id);
  await query("select public.noor_write_campaign($1,'close','{}')", [id]);
  await signIn(creator);
  assert.equal((await query("select * from public.campaign_application_notes")).length, 0);
  assert.equal((await query("select * from public.campaign_application_status_history")).length, 2);
  assert.equal((await query("select * from public.campaign_questions")).length, 10);
  await assert.rejects(query("select public.noor_application_transition($1,'withdraw',null,null)", [application.id]), { code: "PT409" });

  await signIn(admin);
  const [second] = await query(`select * from public.noor_write_campaign(null, 'create',
    '{"name":"Second","brand":"Noor","objective":"Awareness","max_creators":1,
      "registration_start":"2020-01-01","registration_deadline":"2090-01-01"}')`);
  await query("select public.noor_write_campaign($1,'publish','{}')", [second.campaign_id]);
  await signIn(creator);
  const [pending] = await query("select * from public.noor_submit_application($1,$2,'{}','{}','{}',null)",
    [second.campaign_id, account.id]);
  await signIn(other);
  await query("select public.noor_save_creator($1,$2)", [other, { full_name: "Other Creator", email: "other@example.com" }]);
  const [otherAccount] = await query("select * from public.noor_save_social_account($1,null,$2)", [other, {
    platform: "instagram", username: "other", profile_url: "https://www.instagram.com/other/",
  }]);
  const [secondApplicant] = await query("select * from public.noor_submit_application($1,$2,'{}','{}','{}',null)",
    [second.campaign_id, otherAccount.id]);
  await signIn(admin);
  const setStatus = (target, status) => query("select * from public.noor_application_transition($1,'review',$2,null)", [target, status]);
  assert.equal((await setStatus(pending.id, "approved"))[0].status, "approved");
  assert.equal((await setStatus(secondApplicant.id, "waitlisted"))[0].status, "waitlisted");
  await assert.rejects(setStatus(secondApplicant.id, "approved"), { code: "PT409" });
  const slots = async () => (await query("select public.noor_campaign_applicant_statistics($1) as stats", [second.campaign_id]))[0].stats;
  assert.deepEqual(await slots(), {
    total_applications: 2, approved_count: 1, occupied_slots: 1, max_slots: 1,
    available_slots: 0, by_status: { approved: 1, waitlisted: 1 },
  });
  await query("select public.noor_application_transition($1,'deselect',null,'Selection reversed')", [pending.id]);
  assert.equal((await slots()).available_slots, 1);
  await setStatus(secondApplicant.id, "approved");
  await setStatus(secondApplicant.id, "rejected");
  assert.equal((await slots()).occupied_slots, 0);
  const rejected = await query("select previous_status, status from public.campaign_application_status_history where application_id = $1 order by id", [secondApplicant.id]);
  assert.deepEqual(rejected.map((row) => row.status), ["pending", "waitlisted", "approved", "rejected"]);
  assert.equal(rejected.at(-1).previous_status, "approved");
  await signIn(creator);
  const [withdrawn] = await query("select * from public.noor_application_transition($1,'withdraw',null,null)", [pending.id]);
  assert.equal(withdrawn.status, "withdrawn");
  const saveAssignment = (applicationId) => query("select * from public.noor_save_assignment(null,$1,$2)", [
    applicationId, { admin_note: "Private assignment briefing" },
  ]);
  await assert.rejects(saveAssignment(application.id), { code: "42501" });
  await signIn(admin);
  await assert.rejects(saveAssignment(secondApplicant.id), { code: "PT409" });
  const [assignment] = await saveAssignment(application.id);
  await assert.rejects(saveAssignment(application.id), { code: "23505" });
  const [task] = await query("select * from public.campaign_deliverable_progress where assignment_id = $1", [assignment.id]);
  assert.equal(task.sow_option_id, deliverable.id);
  assert.equal(task.quantity, 1);
  const editTask = (due_at) => query("select * from public.noor_save_execution_deliverable(null,$1,$2)",
    [task.id, { due_at, content_type: "TikTok Video" }]);
  await editTask(new Date(Date.now() + 3600000).toISOString());
  assert.equal((await query("select upcoming from public.campaign_deliverable_progress"))[0].upcoming, true);
  const processNotifications = () => query("select public.noor_admin_notification_delivery('process',null,500) as result");
  assert.equal((await processNotifications())[0].result.failed_events,0);
  await editTask("2020-01-01T00:00:00Z");
  assert.equal((await query("select overdue from public.campaign_deliverable_progress"))[0].overdue, true);
  assert.equal((await processNotifications())[0].result.failed_events,0);
  const submitTask = (payload) => query("select * from public.noor_submit_content($1,$2)", [task.id, payload]);
  await signIn(other);
  assert.equal((await query("select * from public.campaign_assignments")).length, 0);
  assert.equal((await query("select * from public.campaign_assignment_progress")).length, 0);
  await assert.rejects(submitTask({ content_url: "https://example.com/content" }), { code: "PT404" });
  await signIn(creator);
  assert.equal((await query("select * from public.campaign_assignment_notes")).length, 0);
  const video = `${creator}/30000000-0000-4000-8000-000000000001.mp4`;
  const proof = `${creator}/30000000-0000-4000-8000-000000000002.png`;
  await query(`insert into storage.objects values ('noor-execution-v1',$1,$2,'{"size":100,"mimetype":"video/mp4"}')`, [video, creator]);
  await query(`insert into storage.objects values ('noor-execution-v1',$1,$2,'{"size":100,"mimetype":"image/png"}')`, [proof, creator]);
  await assert.rejects(query(`insert into storage.objects values ('noor-execution-v1',$1,$2,'{}')`,
    [`${other}/30000000-0000-4000-8000-000000000003.png`, creator]), { code: "42501" });
  await assert.rejects(submitTask({ content_url: "https://example.com/content", proof_path: video }), { code: "PT422" });
  await assert.rejects(submitTask({ content_path: upload }), { code: "PT422" });
  const [v1] = await submitTask({ content_path: video, proof_path: proof });
  assert.equal(v1.version, 1);
  await assert.rejects(submitTask({ content_path: video }), { code: "PT409" });
  const reviewTask = (submission, decision, feedback = null) => query("select * from public.noor_review_content($1,$2,$3)",
    [submission.id, decision, feedback]);
  await assert.rejects(reviewTask(v1, "approved"), { code: "42501" });
  await signIn(other);
  assert.equal((await query("select * from public.campaign_content_submissions")).length, 0);
  assert.equal((await query("select * from storage.objects where bucket_id = 'noor-execution-v1'")).length, 0);
  await signIn(admin);
  assert.equal((await query("select * from storage.objects where bucket_id = 'noor-execution-v1'")).length, 2);
  await reviewTask(v1, "revision_requested", "Add product context.");
  await signIn(creator);
  assert.equal((await query("select feedback from public.campaign_submission_reviews"))[0].feedback, "Add product context.");
  const [v2] = await submitTask({ content_url: "https://example.com/content-v2" });
  assert.equal(v2.version, 2);
  await signIn(admin);
  await reviewTask(v2, "rejected");
  assert.equal((await query("select status from public.campaign_applications where id=$1", [application.id]))[0].status, "approved");
  await signIn(creator);
  const [v3] = await submitTask({ content_url: "https://example.com/content-v3" });
  await signIn(admin);
  await reviewTask(v3, "approved");
  assert.equal((await query("select overdue from public.campaign_deliverable_progress"))[0].overdue, false);
  const [progress] = await query("select * from public.campaign_assignment_progress where assignment_id=$1",[assignment.id]);
  assert.equal(progress.status, "approved");
  assert.equal(Number(progress.approved), 1);
  const [closed] = await query("select * from public.noor_save_assignment($1,null,'{\"status\":\"completed\"}')",[assignment.id]);
  assert.ok(closed.completed_at);
  assert.equal((await query("select * from public.campaign_content_submissions")).length, 3);
  const finance = async (kind, target, payload) =>
    (await query("select public.noor_write_finance($1,$2,$3,$4) as result", [id,kind,target,payload]))[0].result;
  const financialReport = async () =>
    (await query("select public.noor_campaign_financial_report($1) as result", [id]))[0].result;
  await assert.rejects(finance("budget",null,{ budget: "10.001" }), { code: "PT422" });
  await finance("budget",null,{ budget: "200.00", reason: "Approved campaign budget" });
  const draftFee = await finance("fee",null,{
    application_id: application.id, deliverable_id: task.id, amount: "100.00", description: "Agreed TikTok fee",
  });
  assert.equal(Number((await financialReport()).allocated), 0);
  const payment = (amount, reference, status = "paid") => finance("payment",null,{
    amount, fee_id: draftFee.id, payment_method: "bank_transfer", payment_reference: reference,
    payment_date: "2026-01-01", status, notes: "Private finance note",
  });
  await assert.rejects(payment("10.00","too-early"), { code: "PT422" });
  await finance("fee",draftFee.id,{ status: "approved" });
  await assert.rejects(finance("expense",null,{ currency: "IDR" }), { code: "PT422" });
  const receipt = `${admin}/40000000-0000-4000-8000-000000000001.pdf`;
  await query(`insert into storage.objects values ('noor-execution-v1',$1,$2,'{"size":100,"mimetype":"application/pdf"}')`, [receipt,admin]);
  const expense = await finance("expense",null,{
    category: "production", description: "Studio", amount: "20.00", expense_date: "2026-01-01", document_path: receipt,
  });
  await finance("expense",expense.id,{ status: "approved", amount: "25.00" });
  assert.equal((await financialReport()).allocated, "125.00");
  const firstPayment = await payment("30.00","partial");
  assert.equal((await financialReport()).actual_spending, "55.00");
  assert.equal((await financialReport()).remaining_budget, "145.00");
  assert.equal((await financialReport()).outstanding_creator_payments, "70.00");
  const queued = await payment("70.00","balance","pending");
  await assert.rejects(payment("0.01","over"), { code: "PT409" });
  await finance("payment",queued.id,{ status: "cancelled", reason: "Scheduled transfer replaced" });
  assert.equal((await financialReport()).outstanding_creator_payments,"70.00");
  const replacement = await payment("70.00","replacement","pending");
  await finance("payment",replacement.id,{ status: "paid" });
  assert.equal((await financialReport()).actual_spending, "125.00");
  assert.equal((await financialReport()).outstanding_creator_payments, "0.00");
  await finance("expense",expense.id,{ status: "cancelled", reason: "Duplicate studio invoice" });
  const [audit] = await query(`select * from public.campaign_financial_history
    where record_id=$1 and action='cancelled'`, [expense.id]);
  assert.equal(audit.previous_value.status,"approved");
  assert.equal(audit.new_value.status,"cancelled");
  assert.equal(audit.actor_user_id,admin);
  assert.equal(audit.reason,"Duplicate studio invoice");
  await assert.rejects(query("update public.campaign_financial_history set reason='rewritten'"), { code: "42501" });
  assert.equal((await financialReport()).actual_spending,"100.00");
  await assert.rejects(finance("budget",null,{ currency: "IDR" }), { code: "PT409" });
  await db.exec("reset role");
  await query("insert into public.campaign_expenses(campaign_id,amount,currency,payment_reference,settled_at,status) values($1,500,'IDR','legacy',now(),'approved')",[id]);
  await signIn(admin);
  assert.equal((await financialReport()).other_currency_expenses.IDR,"500.00");
  const [dashboard] = await query("select public.noor_dashboard_summary() as result");
  assert.equal(dashboard.result.budget_by_currency.find((row) => row.currency === "IDR").spent,"500.00");
  await signIn(other);
  assert.deepEqual((await query("select public.noor_my_financial_records() as result"))[0].result, []);
  await signIn(creator);
  await assert.rejects(finance("payment",firstPayment.id,{ status: "cancelled" }), { code: "42501" });
  await assert.rejects(financialReport(), { code: "42501" });
  assert.equal((await query("select * from public.campaign_financial_history")).length, 0);
  assert.equal((await query("select * from public.campaign_creator_payments")).length, 0);
  const [personal] = (await query("select public.noor_my_financial_records() as result"))[0].result;
  assert.equal(personal.payment_status,"paid");
  assert.equal(personal.payments.length,3);
  assert.equal(personal.payments[0].notes,undefined);
  assert.equal((await query("select * from storage.objects where name=$1",[receipt])).length,0);
  await assert.rejects(processNotifications(), { code: "42501" });
  assert.equal((await query("select * from public.platform_activity")).length,0);
  await signIn(admin);
  await processNotifications();
  const activity = await query("select action,actor_user_id,new_values from public.platform_activity where entity_id=$1",[application.id]);
  assert.ok(activity.some((row) => row.action==="application_approved" && row.actor_user_id===admin && row.new_values.status==="approved"));
  const [rollbacks] = await query("select count(*) as total from public.notification_events where event_type='application_submitted'");
  assert.equal(Number(rollbacks.total),3);
  assert.equal((await query("select * from public.user_notifications where type='application_submitted'")).length,3);
  assert.equal((await query("select * from public.user_notifications where type='payment_completed'")).length,0);
  assert.equal((await query("select * from public.notification_preferences")).length,0);
  const [adminNotice] = await query("select id from public.user_notifications limit 1");
  await signIn(other);
  await assert.rejects(query("select public.noor_notification_inbox('read',$1)",[adminNotice.id]), { code: "PT404" });
  assert.equal((await query("select * from public.user_notifications where type='payment_completed'")).length,0);
  await signIn(creator);
  const creatorNotices = await query("select * from public.user_notifications");
  for (const event of ["payment_completed","creator_fee_approved","deliverable_deadline_approaching",
    "deliverable_overdue","submission_revision_requested","assignment_deliverables_completed","campaign_registration_opened"]) {
    assert.ok(creatorNotices.some((row) => row.type===event),event);
  }
  assert.ok(creatorNotices.every((row) => row.recipient_user_id===creator));
  const [notice] = creatorNotices;
  const unread = async () => (await query("select public.noor_notification_inbox('count',null) as result"))[0].result.unread;
  const before = await unread();
  await query("select public.noor_notification_inbox('read',$1)",[notice.id]);
  assert.equal(await unread(),before-1);
  await query("select public.noor_notification_inbox('archive',$1)",[notice.id]);
  await query("select public.noor_notification_inbox('read_all',null)");
  assert.equal(await unread(),0);
  await query("select public.noor_save_notification_preferences($1)", [{ categories:{ financial:false } }]);
  await assert.rejects(query("select public.noor_save_notification_preferences($1)",[{ user_id:admin }]), { code:"PT422" });
  await signIn(admin);
  assert.equal((await query("select * from public.notification_preferences")).length,0);
  await finance("fee",draftFee.id,{ amount:"110.00", reason:"Approved scope adjustment" });
  await processNotifications();
  await processNotifications();
  await signIn(creator);
  assert.equal((await query("select * from public.user_notifications where type='creator_fee_adjusted'")).length,0);
  assert.equal((await query("select * from public.user_notifications where type='deliverable_overdue'")).length,1);
  await query("select public.noor_save_notification_preferences($1)", [{ categories:{ system:false } }]);
  await db.exec("reset role");
  await query("select public.noor_enqueue_notification('essential-test','account_security','system','account',$1::text,null,$1::text::uuid,'direct',true)", [creator]);
  await query("select public.noor_enqueue_notification('retry-test','system_test','application','account',$1::text,null,$1::text::uuid,'direct')", [creator]);
  await db.exec(`create function public.test_fail_notice() returns trigger language plpgsql as $$
    begin if new.type='system_test' then raise exception 'simulated delivery error'; end if; return new; end $$;
    create trigger test_notice_failure before insert on public.user_notifications for each row execute function public.test_fail_notice();`);
  await signIn(admin);
  assert.equal((await processNotifications())[0].result.failed_events,1);
  const [failed] = await query("select id,attempts from public.notification_events where state='failed'");
  assert.equal(failed.attempts,1);
  await db.exec("reset role; drop trigger test_notice_failure on public.user_notifications");
  await signIn(admin);
  await query("select public.noor_admin_notification_delivery('retry',$1,null)",[failed.id]);
  await processNotifications();
  await processNotifications();
  await signIn(creator);
  assert.equal((await query("select * from public.user_notifications where type='system_test'")).length,1);
  assert.equal((await query("select * from public.user_notifications where type='account_security'")).length,1);
  const report = async (scope, campaignId = null, creatorId = null, filters = {}) =>
    (await query("select public.noor_analytics_report($1,$2,$3,$4) as result",[scope,campaignId,creatorId,filters]))[0].result;
  await assert.rejects(report("platform"), { code:"42501" });
  await assert.rejects(report("creator",null,other), { code:"42501" });
  const own = await report("creator",null,creator);
  assert.equal(own.applications.total,2);
  assert.equal(own.assignments.completed,1);
  assert.equal(own.deliverables.revision_count,1);
  assert.equal(own.deliverables.on_time_submission_percent,0);
  assert.equal(own.financial_by_currency,null);
  assert.equal(own.creator_finances[0].paid,"100.00");
  await signIn(admin);
  const overview = await report("platform");
  assert.equal(overview.campaigns.total,2);
  assert.equal(overview.creators.registered,2);
  assert.equal(overview.applications.total,3);
  assert.equal(overview.applications.unique_creators,2);
  assert.equal(overview.applications.approval_rate_percent,50);
  assert.equal(overview.applications.application_to_approval_percent,100);
  assert.equal(overview.deliverables.completion_percent,100);
  assert.equal(overview.financial_by_currency.find((row) => row.currency==="USD").actual_spending,"100.00");
  assert.equal(overview.financial_by_currency.find((row) => row.currency==="IDR").actual_spending,"500.00");
  assert.equal((await report("campaign",id)).selection.occupied_slots,1);
  assert.equal((await report("financial",id)).campaign_financials[0].remaining_budget,"100.00");
  assert.equal((await report("platform",null,null,{ from_at:"2000-01-01T00:00:00+07:00",to_at:"2000-01-02T00:00:00+07:00" })).applications.total,0);
  const getTrends = async (from,to,interval) => (await query(
    "select public.noor_analytics_trends($1,$2,$3,$4,'{}') as result",[id,from,to,interval]))[0].result;
  assert.ok((await getTrends("2026-01-01","2026-01-02","day")).some((row) => row.metric==="payments" && row.amount==="100.00"));
  const [window] = await query("select (now() at time zone 'Asia/Jakarta')::date::text as today, ((now() at time zone 'Asia/Jakarta')::date+1)::text as tomorrow");
  assert.ok((await getTrends(window.today,window.tomorrow,"day")).some((row) => row.metric==="application_approvals"));
  await db.exec("reset role");
  await query(`insert into public.campaign_applications(campaign_id,creator_user_id,attempt,submitted_at)
    select $1,$2,n,'2000-12-31T17:00:00Z' from generate_series(2,5001) n`,[id,creator]);
  await signIn(admin);
  const started = performance.now();
  const cohort = await report("campaign",id,null,{ from_at:"2001-01-01T00:00:00+07:00",to_at:"2001-01-02T00:00:00+07:00" });
  assert.equal(cohort.applications.total,5000);
  assert.equal(cohort.applications.unique_creators,1);
  assert.equal((await report("campaign",id,null,{ from_at:"2000-12-31T00:00:00+07:00",to_at:"2001-01-01T00:00:00+07:00" })).applications.total,0);
  const cohortMs = Math.round(performance.now()-started);
  await signIn(creator);
  await assert.rejects(query("update public.user_roles set role='admin' where user_id=$1",[creator]), { code:"42501" });
  await assert.rejects(query("select * from public.api_rate_windows"), { code:"42501" });
  for (let i=0;i<20;i++) assert.equal((await query("select public.noor_api_rate_limit('report') as allowed"))[0].allowed,true);
  assert.equal((await query("select public.noor_api_rate_limit('report') as allowed"))[0].allowed,false);
  await signIn(other);
  assert.equal((await query("select public.noor_api_rate_limit('report') as allowed"))[0].allowed,true);
  await db.exec("reset role");
  const secret = "local-only-replay-test-secret-not-for-deployment";
  await query("insert into public.oauth_replay_configuration(claim_secret_hash) values(encode(sha256(convert_to($1,'UTF8')),'hex'))",[secret]);
  await db.exec("set role anon");
  const digest = "a".repeat(64);
  await assert.rejects(query("select public.noor_claim_oauth_state($1,$2)",[digest,"invalid-secret"]), { code:"42501" });
  assert.equal((await query("select public.noor_claim_oauth_state($1,$2) as claimed",[digest,secret]))[0].claimed,true);
  assert.equal((await query("select public.noor_claim_oauth_state($1,$2) as claimed",[digest,secret]))[0].claimed,false);
  await assert.rejects(query("select * from public.oauth_replay_configuration"), { code:"42501" });
  console.log(`Clean migration chain and Phase 2 through 8 PostgreSQL workflows passed. 5,000-row filtered report took ${cohortMs}ms including boundary check.`);
} finally {
  await db.close();
}
