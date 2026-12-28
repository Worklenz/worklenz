import moment from "moment-timezone";
import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { addDays } from "../../shared/task-hours";
import { getSubmitBlock, getWeekWindow, isWeekInWindow, SUBMIT_BLOCK_MESSAGES, SubmitBlockCode, WeekWindow } from "../../shared/timesheet-submit-rules";
import { assertDay, localDay, snapToWeekStart } from "../../shared/timesheet-week";
import { TimesheetStatus } from "../../shared/timesheet-week.types";
import { getNoTimesheetReason } from "./capabilities.service";
import { TimesheetApiError, timesheetsNotEnabled } from "./timesheet-errors";
import { getTimesheetSettings, getTimesheetWindowSettings, Queryable } from "./timesheet-settings.service";
import { resolveMemberTimezone, getUserWeekHours } from "./week.service";
import { hasRunningTimerInWeek } from "./write-guard.service";

export interface WeekRequestContext {
  userId: string;
  orgId: string;
}

export interface ResolvedWeek {
  weekStart: string;
  window: WeekWindow;
  today: string;
  timezone: string;
}

/**
 * Snaps the requested day to its week and checks it against the back/forward window. A missing `week`
 * means the current week. Throws 400 INVALID_WEEK or 400 WEEK_OUT_OF_RANGE.
 */
export async function resolveRequestedWeek(
  ctx: WeekRequestContext,
  requested: string | undefined,
  client: Queryable = db,
  now: Date = new Date()
): Promise<ResolvedWeek> {
  const [settings, limits] = await Promise.all([getTimesheetSettings(ctx.orgId, client), getTimesheetWindowSettings(ctx.orgId, client)]);
  const { timezone } = await resolveMemberTimezone(client, ctx.userId, process.env);
  const today = localDay(now, timezone);
  const window = getWeekWindow(today, settings.weekStartDay, limits.backWeeks, limits.forwardWeeks);

  let weekStart = window.currentWeekStart;
  if (requested !== undefined && requested !== "") {
    try {
      assertDay(requested);
    } catch {
      throw new TimesheetApiError(400, "INVALID_WEEK", "week must be a date in the form YYYY-MM-DD.");
    }
    weekStart = snapToWeekStart(requested, settings.weekStartDay);
  }
  if (!isWeekInWindow(weekStart, window)) {
    throw new TimesheetApiError(400, "WEEK_OUT_OF_RANGE", "That week is outside the weeks you can open.", {
      earliest: window.earliest,
      latest: window.latest,
    });
  }
  return { weekStart, window, today, timezone };
}

const EVENTS_SQL = `
  SELECT e.id, e.action, e.actor_id, u.name AS actor_name, e.comment, e.created_at
    FROM timesheet_events e
    LEFT JOIN users u ON u.id = e.actor_id
   WHERE e.timesheet_id = $1
   ORDER BY e.created_at, e.id`;

const ROW_SQL = `
  SELECT ts.status, ts.version, ts.submitted_at, ts.submit_note, ts.decided_at, ts.rejection_reason,
         ts.required_seconds, ts.reported_seconds,
         ub.name AS decided_by_name, ts.decided_by
    FROM timesheets ts
    LEFT JOIN users ub ON ub.id = ts.decided_by
   WHERE ts.id = $1`;

const GRID_SQL = `
  SELECT twl.id, twl.task_id, t.name AS task_name, t.billable, p.id AS project_id, p.name AS project_name,
         p.color_code AS project_color, tm.id AS team_id, tm.name AS team_name,
         (twl.created_at AT TIME ZONE $5)::date::text AS day,
         twl.created_at, twl.time_spent::int AS seconds, twl.description
    FROM task_work_log twl
    JOIN tasks t ON t.id = twl.task_id
    JOIN projects p ON p.id = t.project_id
    JOIN teams tm ON tm.id = p.team_id
   WHERE twl.user_id = $1 AND tm.organization_id = $2
     AND twl.created_at >= $3 AND twl.created_at < $4
   ORDER BY p.name, t.name, twl.task_id, twl.created_at, twl.id`;

/** One of the person's own time entries. */
export interface GridLog {
  id: string;
  /** The day it counts on (YYYY-MM-DD, member's timezone). */
  date: string;
  /** ISO 8601 with the member's UTC offset. */
  start: string;
  end: string;
  seconds: number;
  description: string | null;
}

export interface GridRow {
  taskId: string;
  taskName: string;
  billable: boolean;
  projectId: string;
  projectName: string;
  projectColor: string | null;
  teamId: string;
  /** Set only when the person has time in more than one team this week. */
  teamName: string | null;
  /** Seconds per day (YYYY-MM-DD), only for days with time. */
  seconds: Record<string, number>;
  /** Number of log entries per day. A day with several entries cannot be saved from one cell (S4b). */
  entries: Record<string, number>;
  /** The entries behind those numbers, oldest first. */
  logs: GridLog[];
  totalSeconds: number;
}

async function loadGrid(client: Queryable, ctx: WeekRequestContext, periodStart: Date, periodEnd: Date, timezone: string): Promise<GridRow[]> {
  const result = await client.query(GRID_SQL, [ctx.userId, ctx.orgId, periodStart, periodEnd, timezone]);
  const byTask = new Map<string, GridRow>();
  for (const row of result.rows) {
    const taskId = row.task_id as string;
    let grid = byTask.get(taskId);
    if (!grid) {
      grid = {
        taskId,
        taskName: row.task_name as string,
        billable: row.billable === true,
        projectId: row.project_id as string,
        projectName: row.project_name as string,
        projectColor: (row.project_color as string | null) ?? null,
        teamId: row.team_id as string,
        teamName: row.team_name as string,
        seconds: {},
        entries: {},
        logs: [],
        totalSeconds: 0,
      };
      byTask.set(taskId, grid);
    }
    const day = row.day as string;
    const seconds = Number(row.seconds);
    const start = moment(row.created_at as string | Date).tz(timezone);
    grid.seconds[day] = (grid.seconds[day] ?? 0) + seconds;
    grid.entries[day] = (grid.entries[day] ?? 0) + 1;
    grid.totalSeconds += seconds;
    grid.logs.push({
      id: row.id as string,
      date: day,
      start: start.format(),
      end: start.clone().add(seconds, "seconds").format(),
      seconds,
      description: (row.description as string | null) ?? null,
    });
  }
  const rows = Array.from(byTask.values());
  if (new Set(rows.map(r => r.teamId)).size <= 1) for (const row of rows) row.teamName = null;
  return rows;
}

/** GET /my. The week's numbers, status, grid, leave, holidays, the submit verdict and the window. */
export async function getMyWeek(user: IPassportSession, requestedWeek: string | undefined, client: Queryable = db, now: Date = new Date()) {
  const ctx: WeekRequestContext = { userId: user.id as string, orgId: user.organization_id as string };

  const reason = await getNoTimesheetReason(ctx.userId, ctx.orgId, client);
  if (reason) throw timesheetsNotEnabled(reason);

  const resolved = await resolveRequestedWeek(ctx, requestedWeek, client, now);
  const week = await getUserWeekHours(ctx.userId, ctx.orgId, resolved.weekStart, { db: client });
  if (!week.hasTimesheet) throw timesheetsNotEnabled(week.reason);

  const settings = await getTimesheetSettings(ctx.orgId, client);
  const row = week.timesheet;
  const status: TimesheetStatus = row ? row.status : "approved"; // a week before approvals started counts as approved

  const [saved, events, grid, timerRunning] = await Promise.all([
    row ? client.query(ROW_SQL, [row.id]) : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    row ? client.query(EVENTS_SQL, [row.id]) : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    loadGrid(client, ctx, week.periodStart, week.periodEnd, week.timezone),
    hasRunningTimerInWeek(ctx.userId, ctx.orgId, week.weekStart, client),
  ]);
  const detail = saved.rows[0];

  const block: SubmitBlockCode | null = getSubmitBlock({
    status,
    weekStart: week.weekStart,
    today: resolved.today,
    timerRunning,
    requiredSeconds: week.requiredSeconds,
    reportedSeconds: week.reportedSeconds,
    strictSubmit: settings.strictSubmit,
  });

  const editable = status === "open" || status === "rejected" || (status === "approved" && !settings.lockApproved);
  const previous = addDays(week.weekStart, -7);
  const next = addDays(week.weekStart, 7);

  return {
    weekStart: week.weekStart,
    weekEnd: week.weekEnd,
    timezone: week.timezone,
    timezoneIsDefault: week.timezoneIsDefault,
    status,
    version: row ? row.version : null,
    preApprovals: week.preApprovals,
    editable,
    requiredSeconds: week.requiredSeconds,
    loggedSeconds: week.loggedSeconds,
    leaveSeconds: week.leaveSeconds,
    reportedSeconds: week.reportedSeconds,
    availableSeconds: week.availableSeconds,
    strictSubmit: settings.strictSubmit,
    submittedAt: detail?.submitted_at ?? null,
    submitNote: (detail?.submit_note as string | null) ?? null,
    rejection:
      status === "rejected" && detail
        ? { reason: detail.rejection_reason ?? null, by: detail.decided_by_name ?? null, byId: detail.decided_by ?? null, at: detail.decided_at ?? null }
        : null,
    events: events.rows.map(e => ({
      id: e.id,
      action: e.action,
      actorId: e.actor_id ?? null,
      actorName: e.actor_name ?? null,
      comment: e.comment ?? null,
      at: e.created_at,
    })),
    days: week.days.map(d => ({
      date: d.date,
      isWorkingDay: d.isWorkingDay,
      isHoliday: d.isHoliday,
      holidayName: d.holidayName,
      loggedSeconds: d.loggedSeconds,
      leaveSeconds: d.leaveSeconds,
    })),
    holidays: week.holidays,
    grid,
    showTeamLabel: grid.some(r => r.teamName !== null),
    leave: {
      approved: week.days.filter(d => d.leaveSeconds > 0).map(d => ({ date: d.date, seconds: d.leaveSeconds })),
      pending: week.pendingLeave,
    },
    canSubmit: {
      allowed: block === null,
      code: block,
      message: block ? SUBMIT_BLOCK_MESSAGES[block] : null,
    },
    window: {
      earliest: resolved.window.earliest,
      latest: resolved.window.latest,
      currentWeekStart: resolved.window.currentWeekStart,
      previous: previous >= resolved.window.earliest ? previous : null,
      next: next <= resolved.window.latest ? next : null,
    },
    generatedAt: moment(now).toISOString(),
  };
}
