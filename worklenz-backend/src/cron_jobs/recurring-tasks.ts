import { CronJob } from "cron";
import { PoolClient } from "pg";
import { log_error } from "../shared/utils";
import { resolveDueStatusReset, resolveNextOccurrence } from "./recurring-occurrence";
import {
  buildRecurringInheritedFields,
  canAssignRecurringAssignee,
  resolveRecurringAssigneeReporter,
  resolveRecurringReporterForCreate,
  resolveRecurringStartOffsetDays,
  resolveRecurringStatusId,
} from "./recurring-task-inheritance";
import db from "../config/db";
import {
  IRecurringInheritedTaskFields,
  IRecurringSchedule,
  ITaskTemplate,
} from "../interfaces/recurring-tasks";
import moment from "moment-timezone";
import { NotificationsService } from "../services/notifications/notifications.service";

interface IRecurringAssignmentNotification {
  reporterId: string;
  taskId: string;
  userId: string;
  teamId: string;
}

const TIME = process.env.RECURRING_JOBS_INTERVAL || "0 11 * * *";
const TIME_FORMAT = "YYYY-MM-DD";

// Advisory lock ID for preventing concurrent cron execution across instances
const ADVISORY_LOCK_ID = 900100;

// Maximum number of tasks created per single cron tick (across all schedules)
const DEFAULT_MAX_TASKS_PER_TICK = 50;

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const trimmed = (value ?? "").trim();
  // Accept only a whole positive integer; "10abc", "5.5" or "1e3" must not be partially parsed
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

const MAX_TASKS_PER_TICK = parsePositiveInt(process.env.RECURRING_JOBS_MAX_PER_TICK, DEFAULT_MAX_TASKS_PER_TICK);

// By default a schedule that fell behind resumes at its latest due occurrence instead of
// replaying every missed date. Set RECURRING_JOBS_BACKFILL_MISSED=true to replay them.
const BACKFILL_MISSED = process.env.RECURRING_JOBS_BACKFILL_MISSED === "true";

const log = (value: string) => console.log("recurring-task-cron-job:", value);

// Acquire a PostgreSQL advisory lock to prevent concurrent execution.
// IMPORTANT: pg_try_advisory_lock is SESSION-level — the lock belongs to the exact
// connection that ran it. The caller MUST keep using and release the lock on this
// same client; do NOT use the shared pool.query, which hands out arbitrary
// connections and would leak the lock (acquired on one connection, "released" on
// another), permanently blocking every subsequent tick.
async function acquireAdvisoryLock(client: PoolClient): Promise<boolean> {
  const result = await client.query("SELECT pg_try_advisory_lock($1) AS acquired;", [ADVISORY_LOCK_ID]);
  return result.rows[0]?.acquired === true;
}

// Release the advisory lock on the same client that acquired it.
async function releaseAdvisoryLock(client: PoolClient): Promise<void> {
  await client.query("SELECT pg_advisory_unlock($1);", [ADVISORY_LOCK_ID]);
}

/**
 * Notify assignees after a recurring occurrence is committed.
 * Mirrors create_task / quick-assign flows: in-app bell + email queue via
 * notify_task_assignment_update, plus real-time socket push.
 */
export async function notifyRecurringTaskAssignees(
  assignments: IRecurringAssignmentNotification[]
): Promise<void> {
  for (const assignment of assignments) {
    try {
      await NotificationsService.createTaskUpdate(
        "ASSIGN",
        assignment.reporterId,
        assignment.taskId,
        assignment.userId,
        assignment.teamId
      );
    } catch (error) {
      // Don't fail the cron tick if a single notification fails
      log_error(error);
    }
  }
}

async function loadInheritedFieldsFromOriginalTask(
  client: PoolClient,
  originalTaskId: string | null | undefined
): Promise<Partial<IRecurringInheritedTaskFields> | null> {
  if (!originalTaskId) return null;

  const sourceResult = await client.query(
    `
      SELECT
        t.name,
        t.description,
        t.priority_id,
        t.project_id,
        t.reporter_id,
        t.total_minutes,
        t.billable,
        t.due_time::TEXT AS due_time,
        t.issue_type,
        t.epic_id,
        t.story_points,
        t.weight,
        t.fixed_cost,
        t.progress_mode,
        (SELECT phase_id FROM task_phase WHERE task_id = t.id LIMIT 1) AS phase_id,
        CASE
          WHEN t.start_date IS NOT NULL AND t.end_date IS NOT NULL
          THEN (t.end_date::DATE - t.start_date::DATE)
          ELSE NULL
        END AS duration_days
      FROM tasks t
      WHERE t.id = $1
    `,
    [originalTaskId]
  );

  return (sourceResult.rows[0] as Partial<IRecurringInheritedTaskFields> | undefined) || null;
}

async function applyInheritedScalarFields(
  client: PoolClient,
  taskId: string,
  inherited: IRecurringInheritedTaskFields
): Promise<void> {
  await client.query(
    `
      UPDATE tasks
      SET total_minutes = COALESCE($2, total_minutes),
          billable = COALESCE($3, billable),
          due_time = $4::TIME,
          issue_type = COALESCE($5, issue_type),
          epic_id = $6,
          story_points = $7,
          weight = COALESCE($8, weight),
          fixed_cost = COALESCE($9, fixed_cost),
          progress_mode = COALESCE($10::progress_mode_type, progress_mode),
          updated_at = NOW()
      WHERE id = $1
    `,
    [
      taskId,
      inherited.total_minutes,
      inherited.billable,
      inherited.due_time,
      inherited.issue_type,
      inherited.epic_id,
      inherited.story_points,
      inherited.weight,
      inherited.fixed_cost,
      inherited.progress_mode,
    ]
  );
}

async function isTeamMemberOfProject(
  client: PoolClient,
  projectId: string,
  teamMemberId: string
): Promise<boolean> {
  const result = await client.query(
    `
      SELECT 1
      FROM project_members
      WHERE project_id = $1
        AND team_member_id = $2
      LIMIT 1
      FOR SHARE
    `,
    [projectId, teamMemberId]
  );
  return (result.rowCount ?? 0) > 0;
}

async function isUserProjectMember(
  client: PoolClient,
  projectId: string,
  userId: string
): Promise<boolean> {
  const result = await client.query(
    `
      SELECT 1
      FROM project_members pm
      INNER JOIN team_members tm ON tm.id = pm.team_member_id
      INNER JOIN projects p ON p.id = pm.project_id AND p.team_id = tm.team_id
      WHERE pm.project_id = $1
        AND tm.user_id = $2
      LIMIT 1
      FOR SHARE OF pm
    `,
    [projectId, userId]
  );
  return (result.rowCount ?? 0) > 0;
}

async function statusBelongsToProject(
  client: PoolClient,
  statusId: string,
  projectId: string
): Promise<boolean> {
  const result = await client.query(
    `
      SELECT 1
      FROM task_statuses
      WHERE id = $1
        AND project_id = $2
      LIMIT 1
    `,
    [statusId, projectId]
  );
  return (result.rowCount ?? 0) > 0;
}

async function assignRecurringTaskMember(
  client: PoolClient,
  createdTaskId: string,
  projectId: string,
  teamMemberId: string,
  assignedBy: string,
  pendingNotifications: IRecurringAssignmentNotification[]
): Promise<void> {
  // create_bulk_task_assignees auto-adds missing project_members rows; skip
  // anyone who is no longer on the project so recurring generation cannot
  // re-add removed members.
  const isMember = await isTeamMemberOfProject(client, projectId, teamMemberId);
  if (!canAssignRecurringAssignee(isMember)) return;

  const assignResult = await client.query(
    `SELECT create_bulk_task_assignees($1, $2, $3, $4) AS assignment`,
    [teamMemberId, projectId, createdTaskId, assignedBy]
  );
  const assignment = assignResult.rows[0]?.assignment as
    | { user_id?: string; team_id?: string }
    | undefined;

  if (assignment?.user_id && assignment?.team_id) {
    pendingNotifications.push({
      reporterId: assignedBy,
      taskId: createdTaskId,
      userId: assignment.user_id,
      teamId: assignment.team_id,
    });
  }
}

async function inheritAssigneesFromOriginalTask(
  client: PoolClient,
  createdTaskId: string,
  originalTaskId: string,
  projectId: string,
  fallbackReporterId: string | null,
  pendingNotifications: IRecurringAssignmentNotification[]
): Promise<void> {
  // Only consider assignees who are still project members.
  const assigneesResult = await client.query(
    `
      SELECT ta.team_member_id, ta.assigned_by
      FROM tasks_assignees ta
      INNER JOIN project_members pm
        ON pm.team_member_id = ta.team_member_id
       AND pm.project_id = $2
      WHERE ta.task_id = $1
    `,
    [originalTaskId, projectId]
  );

  for (const assignee of assigneesResult.rows as Array<{
    team_member_id?: string;
    assigned_by?: string | null;
  }>) {
    const assignedBy = resolveRecurringAssigneeReporter(
      assignee.assigned_by,
      fallbackReporterId
    );
    if (!assignee.team_member_id || !assignedBy) continue;

    await assignRecurringTaskMember(
      client,
      createdTaskId,
      projectId,
      assignee.team_member_id,
      assignedBy,
      pendingNotifications
    );
  }
}

async function inheritAssigneesFromTemplate(
  client: PoolClient,
  createdTaskId: string,
  template: ITaskTemplate,
  projectId: string,
  pendingNotifications: IRecurringAssignmentNotification[]
): Promise<void> {
  if (!template.assignees || !Array.isArray(template.assignees)) return;

  for (const assignee of template.assignees) {
    const assignedBy = resolveRecurringAssigneeReporter(
      assignee.assigned_by,
      template.reporter_id
    );
    if (!assignee.team_member_id || !assignedBy) continue;

    // Use the occurrence project (may differ from template.project_id if the
    // live task was moved). Membership is always checked against that project.
    await assignRecurringTaskMember(
      client,
      createdTaskId,
      projectId,
      assignee.team_member_id,
      assignedBy,
      pendingNotifications
    );
  }
}

async function inheritLabelsFromOriginalTask(
  client: PoolClient,
  createdTaskId: string,
  originalTaskId: string
): Promise<void> {
  await client.query(
    `
      INSERT INTO task_labels (task_id, label_id)
      SELECT $1, label_id
      FROM task_labels
      WHERE task_id = $2
      ON CONFLICT (task_id, label_id) DO NOTHING
    `,
    [createdTaskId, originalTaskId]
  );
}

async function inheritLabelsFromTemplate(
  client: PoolClient,
  createdTaskId: string,
  template: ITaskTemplate
): Promise<void> {
  if (!template.labels || !Array.isArray(template.labels)) return;

  for (const label of template.labels) {
    if (!label.label_id) continue;
    await client.query(`SELECT add_or_remove_task_label($1, $2) AS labels;`, [
      createdTaskId,
      label.label_id,
    ]);
  }
}

async function inheritCustomColumnsFromOriginalTask(
  client: PoolClient,
  createdTaskId: string,
  originalTaskId: string
): Promise<void> {
  await client.query(
    `
      INSERT INTO cc_column_values (
        task_id, column_id, text_value, number_value, date_value, boolean_value, json_value
      )
      SELECT $1, column_id, text_value, number_value, date_value, boolean_value, json_value
      FROM cc_column_values
      WHERE task_id = $2
      ON CONFLICT (task_id, column_id) DO NOTHING
    `,
    [createdTaskId, originalTaskId]
  );
}

// Create a single recurring task from a template, inheriting the original task's properties
export async function createSingleRecurringTask(
  template: ITaskTemplate & IRecurringSchedule,
  nextEndDate: moment.Moment
): Promise<boolean> {
  const client = await db.pool.connect();
  const pendingNotifications: IRecurringAssignmentNotification[] = [];

  try {
    await client.query("BEGIN");

    const source = await loadInheritedFieldsFromOriginalTask(client, template.task_id);
    const inherited = buildRecurringInheritedFields(source, template);

    // Preserve duration_days = 0 as same-day start/end; null leaves start unset.
    const startOffsetDays = resolveRecurringStartOffsetDays(inherited.duration_days);
    const startDate =
      startOffsetDays === null
        ? null
        : nextEndDate.clone().subtract(startOffsetDays, "days").format(TIME_FORMAT);

    // Guard cross-project status_id (task moved after recurring was enabled).
    const statusIsValid = template.status_id
      ? await statusBelongsToProject(client, template.status_id, inherited.project_id)
      : false;
    const statusId = resolveRecurringStatusId(template.status_id, statusIsValid);

    // create_quick_task may re-add removed admin reporters via auto-assign;
    // keep reporter_id non-null for tasks.reporter_id NOT NULL and pass
    // skip_auto_assign when they are not a current project_members row.
    const reporterIsMember = inherited.reporter_id
      ? await isUserProjectMember(client, inherited.project_id, inherited.reporter_id)
      : false;
    const { reporterIdForCreate, skipAutoAssign } =
      resolveRecurringReporterForCreate(inherited.reporter_id, reporterIsMember);

    const taskData = {
      name: inherited.name,
      description: inherited.description,
      priority_id: inherited.priority_id,
      project_id: inherited.project_id,
      reporter_id: reporterIdForCreate,
      skip_auto_assign: skipAutoAssign,
      // Prefer the snapshot status from when recurring was enabled (so a
      // completed original does not spawn already-done occurrences), but only
      // when that status still belongs to the occurrence's project.
      status_id: statusId,
      phase_id: inherited.phase_id,
      start_date: startDate,
      end_date: nextEndDate.format(TIME_FORMAT),
      schedule_id: template.schedule_id,
    };

    const createTaskResult = await client.query(
      `SELECT create_quick_task($1::json) as task;`,
      [JSON.stringify(taskData)]
    );
    const createdTask = createTaskResult.rows[0]?.task as { id?: string } | undefined;

    if (!createdTask?.id) {
      await client.query("ROLLBACK");
      return false;
    }

    await applyInheritedScalarFields(client, createdTask.id, inherited);

    if (template.task_id) {
      await inheritAssigneesFromOriginalTask(
        client,
        createdTask.id,
        template.task_id,
        inherited.project_id,
        inherited.reporter_id,
        pendingNotifications
      );
      await inheritLabelsFromOriginalTask(client, createdTask.id, template.task_id);
      await inheritCustomColumnsFromOriginalTask(
        client,
        createdTask.id,
        template.task_id
      );
    } else {
      // Fallback for legacy/orphan templates that no longer point at a live task
      await inheritAssigneesFromTemplate(
        client,
        createdTask.id,
        template,
        inherited.project_id,
        pendingNotifications
      );
      await inheritLabelsFromTemplate(client, createdTask.id, template);
    }

    // Update schedule tracking
    const updateScheduleQuery = `
      UPDATE task_recurring_schedules
      SET last_checked_at = NOW(),
          last_created_task_end_date = $1::DATE,
          occurrence_count = COALESCE(occurrence_count, 0) + 1
      WHERE id = $2;
    `;
    await client.query(updateScheduleQuery, [
      nextEndDate.format(TIME_FORMAT),
      template.schedule_id,
    ]);

    await client.query("COMMIT");
    log(
      `Created recurring task "${inherited.name}" due ${nextEndDate.format(TIME_FORMAT)}`
    );

    if (pendingNotifications.length > 0) {
      await notifyRecurringTaskAssignees(pendingNotifications);
    }

    return true;
  } catch (error: any) {
    await client.query("ROLLBACK");

    // Handle unique constraint violation gracefully (duplicate task for same date)
    if (error?.code === "23505") {
      log(
        `Skipped duplicate: "${template.name}" for ${nextEndDate.format(TIME_FORMAT)}`
      );
      return false;
    }
    throw error;
  } finally {
    client.release();
  }
}

// Change status of the original task based on recurring schedule
async function changeTaskStatus(
  template: ITaskTemplate & IRecurringSchedule & { target_status_id: string | null },
  nextEndDate: moment.Moment
): Promise<boolean> {
  const client = await db.pool.connect();
  try {
    await client.query("BEGIN");

    // Get the original task ID from the template
    const getTaskQuery = `SELECT task_id FROM task_recurring_templates WHERE schedule_id = $1 LIMIT 1;`;
    const taskResult = await client.query(getTaskQuery, [template.schedule_id]);
    const taskId = taskResult.rows[0]?.task_id;

    if (!taskId) {
      await client.query("ROLLBACK");
      log(`No task found for schedule ${template.schedule_id}`);
      return false;
    }

    // Determine target status: use target_status_id if provided, otherwise get default Todo status
    let targetStatusId = template.target_status_id;
    
    if (!targetStatusId) {
      // Get the default Todo status for this project
      const defaultStatusQuery = `
        SELECT id FROM task_statuses 
        WHERE project_id = $1 
          AND category_id IN (SELECT id FROM sys_task_status_categories WHERE is_todo IS TRUE)
        LIMIT 1;
      `;
      const statusResult = await client.query(defaultStatusQuery, [template.project_id]);
      targetStatusId = statusResult.rows[0]?.id;

      if (!targetStatusId) {
        await client.query("ROLLBACK");
        log(`No Todo status found for project ${template.project_id}`);
        return false;
      }
    }

    // Get the status category information to determine if it's a "done" status
    const statusCategoryQuery = `
      SELECT sc.is_done, sc.is_todo, sc.is_doing
      FROM task_statuses ts
      JOIN sys_task_status_categories sc ON ts.category_id = sc.id
      WHERE ts.id = $1;
    `;
    const categoryResult = await client.query(statusCategoryQuery, [targetStatusId]);
    const statusCategory = categoryResult.rows[0];

    // Get current progress value
    const progressQuery = `
      SELECT progress_value, manual_progress
      FROM tasks
      WHERE id = $1;
    `;
    const progressResult = await client.query(progressQuery, [taskId]);
    const currentProgress = progressResult.rows[0]?.progress_value;

    // Handle progress updates based on status category
    if (statusCategory?.is_done) {
      // Moving to "done" status - set progress to 100% if not already
      if (currentProgress !== 100) {
        await client.query(`
          UPDATE tasks
          SET progress_value = 100, manual_progress = TRUE
          WHERE id = $1;
        `, [taskId]);
        log(`Task ${taskId} moved to done status - progress set to 100%`);
      }
    } else {
      // Moving from "done" to "todo" or "doing" - reset manual_progress to FALSE
      // so progress can be recalculated based on subtasks
      await client.query(`
        UPDATE tasks
        SET manual_progress = FALSE
        WHERE id = $1;
      `, [taskId]);
      log(`Task ${taskId} moved from done status - manual_progress reset to FALSE`);
    }

    // Update the task status
    const updateTaskQuery = `
      UPDATE tasks 
      SET status_id = $1,
          updated_at = NOW()
      WHERE id = $2;
    `;
    await client.query(updateTaskQuery, [targetStatusId, taskId]);

    // Update schedule tracking
    const updateScheduleQuery = `
      UPDATE task_recurring_schedules
      SET last_checked_at = NOW(),
          last_created_task_end_date = $1::DATE,
          occurrence_count = COALESCE(occurrence_count, 0) + 1
      WHERE id = $2;
    `;
    await client.query(updateScheduleQuery, [nextEndDate.format(TIME_FORMAT), template.schedule_id]);

    await client.query("COMMIT");
    log(`Changed status for recurring task "${template.name}" on ${nextEndDate.format(TIME_FORMAT)}`);
    return true;
  } catch (error: any) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function onRecurringTaskJobTick() {
  // Hold a single dedicated connection for the lifetime of the lock. The advisory
  // lock is session-scoped, so acquire + release must run on this exact client.
  const lockClient = await db.pool.connect();
  let lockAcquired = false;

  try {
    // Safeguard 1: Advisory lock — prevent concurrent execution
    lockAcquired = await acquireAdvisoryLock(lockClient);
    if (!lockAcquired) {
      log("(cron) Skipped — another instance is already running.");
      return;
    }

    log("(cron) Recurring tasks job started.");

    // Safeguard 2: Only fetch active schedules for non-archived, non-deleted projects
    // Join with timezones to get the timezone name for timezone-aware date calculations
    const templatesQuery = `
      SELECT
        t.*,
        s.schedule_type,
        s.days_of_week,
        s.day_of_month,
        s.date_of_month,
        s.week_of_month,
        s.interval_days,
        s.interval_weeks,
        s.interval_months,
        s.start_date AS schedule_start_date,
        s.end_date AS schedule_end_date,
        s.max_occurrences,
        s.occurrence_count,
        s.is_active,
        s.last_checked_at,
        s.last_created_task_end_date,
        TO_CHAR(s.last_created_task_end_date, 'YYYY-MM-DD') AS last_applied_date,
        s.created_at AS schedule_created_at,
        s.recurring_mode,
        s.target_status_id,
        COALESCE(tz.name, 'UTC') AS timezone_name,
        (SELECT MAX(end_date) FROM tasks WHERE schedule_id = s.id) AS last_task_end_date
      FROM task_recurring_templates t
      JOIN task_recurring_schedules s ON t.schedule_id = s.id
      JOIN projects p ON t.project_id = p.id
      LEFT JOIN timezones tz ON s.timezone_id = tz.id
      WHERE s.is_active IS NOT FALSE
        AND (s.end_date IS NULL OR s.end_date >= CURRENT_DATE)
        AND (s.max_occurrences IS NULL OR COALESCE(s.occurrence_count, 0) < s.max_occurrences)
      ORDER BY s.created_at ASC;
    `;

    const templatesResult = await db.query(templatesQuery);
    const templates = templatesResult.rows as (ITaskTemplate & IRecurringSchedule & {
      schedule_start_date: Date | null;
      schedule_end_date: Date | null;
      max_occurrences: number | null;
      occurrence_count: number | null;
      is_active: boolean;
      schedule_created_at: Date;
      last_applied_date: string | null;
      timezone_name: string;
      recurring_mode: 'create_task' | 'change_status';
      target_status_id: string | null;
    })[];

    let createdTaskCount = 0;

    for (const template of templates) {
      // Safeguard 3: Per-tick global cap
      if (createdTaskCount >= MAX_TASKS_PER_TICK) {
        log(`(cron) Reached per-tick cap of ${MAX_TASKS_PER_TICK} tasks. Remaining will be processed next tick.`);
        break;
      }

      try {
        // Use the schedule's timezone for all date comparisons
        const tz = template.timezone_name || "UTC";
        const now = moment.tz(tz);

        // Determine the reference date: latest existing task's end_date, or schedule creation date
        const lastTaskEndDate = template.last_task_end_date
          ? moment(template.last_task_end_date).tz(tz)
          : moment(template.schedule_created_at).tz(tz);

        const recurringMode = template.recurring_mode || 'create_task';
        const isStatusReset = recurringMode === 'change_status';

        let occurrence;
        if (isStatusReset) {
          const anchor = template.last_applied_date
            ? moment.tz(template.last_applied_date, TIME_FORMAT, tz)
            : moment(template.schedule_created_at).tz(tz);
          occurrence = resolveDueStatusReset(template, anchor, now);
          if (!occurrence) continue;
        } else {
          // Calculate the next occurrence date, passing over missed ones unless backfill is enabled
          occurrence = resolveNextOccurrence(template, lastTaskEndDate, now, !BACKFILL_MISSED);
        }
        const { nextEndDate, skippedCount } = occurrence;

        // Safeguard 4: End condition — don't create past the schedule's end_date
        if (template.schedule_end_date && nextEndDate.isAfter(moment(template.schedule_end_date).tz(tz))) {
          log(`Skipped "${template.name}" (schedule_id: ${template.schedule_id}): past end_date ${template.schedule_end_date}`);
          continue;
        }

        // Check max_occurrences (already filtered in WHERE, but double-check for safety)
        if (template.max_occurrences && (template.occurrence_count || 0) >= template.max_occurrences) {
          log(`Skipped "${template.name}" (schedule_id: ${template.schedule_id}): reached max_occurrences ${template.max_occurrences}`);
          continue;
        }

        // "Create next 1 only" model:
        // Only create if there are no future tasks already created for this schedule
        // Use day-level comparison since last_task_end_date is a DATE field (no time component)
        const hasFutureTask = template.last_task_end_date
          ? moment(template.last_task_end_date).tz(tz).isSameOrAfter(now, 'day')
          : false;

        if (!isStatusReset && hasFutureTask) {
          continue;
        }

        // Handle based on recurring mode
        let created = false;

        if (isStatusReset) {
          created = await changeTaskStatus(template, nextEndDate);
        } else {
          created = await createSingleRecurringTask(template, nextEndDate);
        }

        if (created) {
          createdTaskCount++;
          if (skippedCount > 0) {
            log(`Skipped ${skippedCount} missed occurrence(s) for "${template.name}" (schedule_id: ${template.schedule_id}), resumed at ${nextEndDate.format(TIME_FORMAT)}`);
          }
        }
      } catch (templateError) {
        log_error(`Error processing template "${template.name}" (schedule: ${template.schedule_id})`);
        log_error(templateError);
      }
    }

    log(`(cron) Recurring tasks job ended. Created ${createdTaskCount} task(s).`);
  } catch (error) {
    log_error(error);
    log("(cron) Recurring task job ended with errors.");
  } finally {
    if (lockAcquired) {
      try {
        await releaseAdvisoryLock(lockClient);
      } catch (releaseError) {
        log_error(releaseError);
      }
    }
    lockClient.release();
  }
}

export function startRecurringTasksJob() {
  log("(cron) Recurring task job ready.");
  const job = new CronJob(
    TIME,
    () => void onRecurringTaskJobTick(),
    () => log("(cron) Recurring task job successfully executed."),
    true
  );
  job.start();
}