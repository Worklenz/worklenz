import {startDailyDigestJob} from "./daily-digest-job";
import {startNotificationsJob} from "./notifications-job";
import {startProjectDigestJob} from "./project-digest-job";
import {startPlanTrialExpirationJob} from "../jobs/plan-trial-expiration-job";
import {startDigestScheduler} from "./digest-scheduler";
import {startClientPurgeJob} from "./client-purge-job";
import {startAnalyticsReportScheduleJob} from "./analytics-report-schedule-job";
import {startPublicApiCleanupJob} from "./public-api-cleanup-job";

export function startCronJobs() {
  startNotificationsJob();
  startDailyDigestJob();
  startProjectDigestJob();
  startDigestScheduler();
  startAnalyticsReportScheduleJob();

  // Initialize plan trial expiration job
  startPlanTrialExpirationJob();

  // Retention purge of deleted Client Portal clients (report-only unless CLIENT_PURGE_ENABLED=true)
  startClientPurgeJob();

  // Cleanup expired Public API (/v1) rate counters, idempotency keys, and old usage logs
  startPublicApiCleanupJob();
}
