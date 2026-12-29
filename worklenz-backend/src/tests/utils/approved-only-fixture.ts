import { Pool } from "pg";
import { addDays } from "../../shared/task-hours";
import { snapToWeekStart } from "../../shared/timesheet-week";
import { IDS, insertLog, seedReportData } from "./report-harness";

/**
 * One log for every approved-only rule (S12). Weeks are Monday-based in UTC and relative to today,
 * so the back window (3 weeks) is where the tests expect it.
 */
export const GINA = "00000000-0000-4000-8000-000000000014";
export const JO = "00000000-0000-4000-8000-000000000015";

export const thisWeek = snapToWeekStart(new Date().toISOString().slice(0, 10), 1);
export const weekAt = (offset: number): string => addDays(thisWeek, offset * 7);

export const HOURS = { counted: 23.5, pending: 6.5, excluded: 10, all: 40 };
export const RANGE = { from: weekAt(-12), to: addDays(weekAt(0), 6) };

export async function seedApprovedOnly(pool: Pool): Promise<void> {
  await seedReportData(pool);
  const role = IDS.memberRole;
  const join = async (userId: string, memberId: string, name: string, guest: boolean, joined: string) => {
    await pool.query("INSERT INTO users (id, name, email, timezone_id) VALUES ($1, $2, $3, (SELECT id FROM timezones WHERE name = 'UTC'))",
      [userId, name, `${name.split(" ")[0].toLowerCase()}@example.test`]);
    await pool.query(
      `INSERT INTO team_members (id, user_id, team_id, role_id, is_guest, reports_to_member_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [memberId, userId, IDS.team, role, guest, IDS.leadMember, `${joined}T00:00:00Z`]);
  };
  await join(GINA, "00000000-0000-4000-8000-000000000024", "Gina Guest", true, "2025-01-01");
  await join(JO, "00000000-0000-4000-8000-000000000025", "Jo Joiner", false, weekAt(-2));

  // Approvals enabled on the Wednesday of week -10: that week is the first that needs approval.
  await pool.query(
    `INSERT INTO timesheet_settings (organization_id, enabled, approvals_enabled_at, reports_approved_only, back_weeks)
     VALUES ($1, TRUE, $2, TRUE, 3)`, [IDS.org, `${addDays(weekAt(-10), 2)}T00:00:00Z`]);
  await pool.query("INSERT INTO timesheet_member_settings (organization_id, user_id, exempt) VALUES ($1, $2, TRUE)",
    [IDS.org, IDS.lead]);

  const row = (userId: string, offset: number, status: string) => pool.query(
    `INSERT INTO timesheets (user_id, organization_id, week_start, timezone, period_start, period_end, status)
     VALUES ($1, $2, $3::date, 'UTC', $4, $5, $6)`,
    [userId, IDS.org, weekAt(offset), `${weekAt(offset)}T00:00:00Z`, `${weekAt(offset + 1)}T00:00:00Z`, status]);
  const log = (userId: string, offset: number, hours: number, taskId = IDS.billableTask) =>
    insertLog(pool, userId, taskId, `${addDays(weekAt(offset), 1)}T10:00:00Z`, hours);

  await log(IDS.ann, -11, 5);                                                   // before approvals: counted
  await log(IDS.ann, -8, 3);                    await row(IDS.ann, -8, "open"); // old, not approved: excluded
  await log(IDS.ann, -6, 8);                    await row(IDS.ann, -6, "approved"); // counted
  await log(IDS.ann, -4, 7, IDS.betaTask);      await row(IDS.ann, -4, "rejected"); // just outside: excluded
  await log(IDS.ann, -3, 2);                    await row(IDS.ann, -3, "open"); // earliest window week: pending
  await log(IDS.ann, -1, 0.5, IDS.internalTask);                                // required, no row yet: pending
  await log(IDS.bob, -2, 4, IDS.betaTask);      await row(IDS.bob, -2, "submitted"); // pending
  await log(IDS.bob, -1, 6);                    await row(IDS.bob, -1, "approved"); // counted
  await log(IDS.lead, -1, 1, IDS.betaTask);     await row(IDS.lead, -1, "open"); // exempt with a row: counted
  await log(GINA, -1, 1.5, IDS.betaTask);                                       // guest: counted
  await log(JO, -5, 2);                                                         // before joining: counted
}
