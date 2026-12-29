import { CronJob } from "cron";

import db from "../config/db";
import { runTimesheetDeadlines } from "../services/timesheets/timesheet-deadlines.service";
import { log_error } from "../shared/utils";

const SCHEDULE = "*/15 * * * *";
const LOCK_KEY = "worklenz-timesheet-deadlines";

/** One run, on one server at a time. Never throws. */
export async function onTimesheetDeadlinesTick(now: Date = new Date()): Promise<void> {
  try {
    // A session advisory lock is taken and released on the same pooled client.
    const client = await db.connect();
    let locked = false;
    try {
      const lock = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [LOCK_KEY]);
      locked = lock.rows[0]?.locked === true;
      if (!locked) return;

      const counts = await runTimesheetDeadlines(now);
      console.info(
        `[timesheet-deadlines] ${counts.organizations} organizations, ${counts.memberReminders} member reminders, ` +
          `${counts.approverDigests} approver digests, ${counts.failures} failures`
      );
    } finally {
      try {
        if (locked) await client.query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_KEY]);
      } finally {
        client.release();
      }
    }
  } catch (error) {
    log_error(error);
  }
}

export function startTimesheetDeadlinesJob(): void {
  new CronJob(SCHEDULE, () => void onTimesheetDeadlinesTick(), null, true);
}
