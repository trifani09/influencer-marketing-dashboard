-- Optional operator setup. Enable Supabase Cron before running this script.
-- A named job can be updated by rerunning this script.
select cron.schedule(
  'noor-notification-delivery',
  '*/5 * * * *',
  $job$select public.noor_process_notification_events(100)$job$
);
