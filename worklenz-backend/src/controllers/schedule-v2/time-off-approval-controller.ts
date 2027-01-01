import type { PoolClient } from "pg";
import db from "../../config/db";
import HandleExceptions from "../../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import WorklenzControllerBase from "../worklenz-controller-base";
import { withTransaction } from "../../shared/with-transaction";
import TimeOffController, { ICaller } from "./time-off-controller";
import { ResolutionConflictError } from "../../services/time-off/time-off-resolution-planner";
import {
  LeaveRecord,
  RESOLUTION_ACTIONS,
  ResolutionChoice,
  applyResolutions,
  countConflictingTasks,
  loadAddedMembers,
  loadLeave,
  loadLeaveContext,
} from "../../services/time-off/time-off-resolution.service";
import { notifyRequesterOfDecision, publishTimeOffChange } from "../../services/time-off/time-off-notifications.service";
import { log_error } from "../../shared/utils";
import { publishAssigneeChanges } from "../../services/tasks/apply-task-assignee-change";

const NOTE_MAX = 500;
const RESOLUTIONS_MAX = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (res: IWorkLenzResponse, status: number, message: string) =>
  res.status(status).send(new ServerResponse(false, null, message));

/** Validates the `resolutions` array of approve/resolve. Returns an error message, or the cleaned list. */
function parseResolutions(raw: unknown): { error: string } | { choices: ResolutionChoice[] } {
  if (raw === undefined || raw === null) return { choices: [] };
  if (!Array.isArray(raw)) return { error: "resolutions must be an array" };
  if (raw.length > RESOLUTIONS_MAX) return { error: `At most ${RESOLUTIONS_MAX} resolutions are accepted` };

  const choices: ResolutionChoice[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return { error: "Each resolution must be an object" };
    const { task_id, action, to_member_id } = item as Record<string, unknown>;
    if (typeof task_id !== "string" || !UUID.test(task_id)) return { error: "Each resolution needs a valid task_id" };
    if (typeof action !== "string" || !(RESOLUTION_ACTIONS as readonly string[]).includes(action)) {
      return { error: `action must be one of ${RESOLUTION_ACTIONS.join(", ")}` };
    }
    if (action === "reassign" && (typeof to_member_id !== "string" || !UUID.test(to_member_id))) {
      return { error: "reassign needs a valid to_member_id" };
    }
    choices.push({
      task_id,
      action: action as ResolutionChoice["action"],
      to_member_id: action === "reassign" ? (to_member_id as string) : undefined,
    });
  }
  return { choices };
}

function parseNote(raw: unknown, required: boolean): { error: string } | { note: string | null } {
  const note = typeof raw === "string" ? raw.trim() : "";
  if (note.length > NOTE_MAX) return { error: `note must be at most ${NOTE_MAX} characters` };
  if (required && !note) return { error: "A note is required" };
  return { note: note || null };
}

/** Owner/Admin check, then the leave. Sends the error response and returns null when either fails. */
async function authorize(
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  client: Pick<PoolClient, "query">,
  leaveId: string,
  forUpdate = false
): Promise<{ caller: ICaller; leave: LeaveRecord } | null> {
  const caller = await TimeOffController.getCaller(req.user);
  if (!caller || !caller.isApprover) {
    fail(res, 403, "Only an Owner or Admin can do this");
    return null;
  }
  const leave = await loadLeave(client as PoolClient, leaveId, forUpdate);
  if (!leave || leave.organizationId !== caller.organizationId) {
    fail(res, 404, "Time-off entry not found");
    return null;
  }
  return { caller, leave };
}

const rowAfterDecision = (leaveId: string, client: PoolClient) =>
  client.query(
    `SELECT id, team_member_id, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date,
            reason, is_full_day, hours_off, timezone, type, status, requested_by, decided_by, decided_at, decision_note
     FROM member_time_off WHERE id = $1`,
    [leaveId]
  );

/** The team the member belongs to: where their notifications are stored. Falls back when the lookup fails. */
const teamOfMember = async (teamMemberId: string, fallback: string): Promise<string> => {
  try {
    const result = await db.query(`SELECT team_id FROM team_members WHERE id = $1`, [teamMemberId]);
    return result.rows[0]?.team_id ?? fallback;
  } catch (error) {
    log_error(error);
    return fallback;
  }
};

/**
 * Delivery after COMMIT. The decision is already durable, so a failing step is logged and the next one
 * still runs: the caller must never answer "failed" for something that was saved.
 */
async function deliverAfterCommit(steps: Array<() => Promise<unknown>>): Promise<void> {
  for (const step of steps) {
    try {
      await step();
    } catch (error) {
      log_error(error);
    }
  }
}

/** The request revision the approver reviewed, as returned by getAffectedTasks. */
const parseRevision = (raw: unknown): string | null => (typeof raw === "string" && raw.length > 0 && raw.length <= 64 ? raw : null);

type Failure = { status: number; message: string };
type Approved = { leave: LeaveRecord; timeOff: Record<string, unknown> } & Awaited<ReturnType<typeof applyResolutions>>;

export default class TimeOffApprovalController extends WorklenzControllerBase {
  /** Maps the planner's conflict errors to HTTP statuses; anything else is a real failure. */
  private static handleKnownError(res: IWorkLenzResponse, error: unknown): IWorkLenzResponse | null {
    if (error instanceof ResolutionConflictError) return fail(res, error.status, error.message);
    return null;
  }

  /** Number of pending requests, and how many of them already started. Owner/Admin only. */
  @HandleExceptions()
  public static async getPendingCount(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const caller = await TimeOffController.getCaller(req.user);
    if (!caller || !caller.isApprover) return fail(res, 403, "Only an Owner or Admin can see pending requests");

    const result = await db.query(
      `SELECT COUNT(*)::int AS count,
              COUNT(*) FILTER (WHERE start_date::date < CURRENT_DATE)::int AS overdue_count
       FROM member_time_off
       WHERE organization_id = $1 AND status = 'pending'`,
      [caller.organizationId]
    );
    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }

  /**
   * Approved time off that still has tasks needing a decision, for the Planner and the Time Off tab.
   * Owner/Admin only. Looks at all leave that has not ended yet: a cap would hide whatever came after it.
   */
  @HandleExceptions()
  public static async getConflicts(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const caller = await TimeOffController.getCaller(req.user);
    if (!caller || !caller.isApprover) return fail(res, 403, "Only an Owner or Admin can see time-off conflicts");

    const { startDate, endDate } = req.query as { startDate?: string; endDate?: string };
    const isDay = (value?: string) => !!value && /^\d{4}-\d{2}-\d{2}$/.test(value);
    if ((startDate && !isDay(startDate)) || (endDate && !isDay(endDate))) {
      return fail(res, 400, "startDate and endDate must be YYYY-MM-DD dates");
    }

    // Only leave with an undecided open task in its remaining days is read further, so the work grows
    // with the open conflicts and not with the number of approved leaves.
    const leaves = await db.query(
      `SELECT l.id
       FROM member_time_off l
       WHERE l.organization_id = $1
         AND l.status = 'approved'
         AND l.end_date::date >= GREATEST(CURRENT_DATE, COALESCE($2::date, CURRENT_DATE))
         AND ($3::date IS NULL OR l.start_date::date <= $3::date)
         AND EXISTS (
           SELECT 1
           FROM tasks_assignees ta
           JOIN tasks t ON t.id = ta.task_id
           JOIN projects p ON p.id = t.project_id
           JOIN teams team ON team.id = p.team_id AND team.organization_id = l.organization_id
           LEFT JOIN task_statuses ts ON ts.id = t.status_id
           LEFT JOIN sys_task_status_categories c ON c.id = ts.category_id
           WHERE ta.team_member_id = l.team_member_id
             AND t.archived = FALSE
             AND COALESCE(c.is_done, FALSE) = FALSE
             AND COALESCE(t.start_date, t.end_date)::date <= l.end_date::date
             AND COALESCE(t.end_date, t.start_date)::date >= GREATEST(l.start_date::date, CURRENT_DATE)
             AND NOT EXISTS (
               SELECT 1 FROM time_off_task_resolutions r
               WHERE r.time_off_id = l.id AND r.task_id = t.id AND r.active = TRUE
             )
         )
       ORDER BY l.start_date`,
      [caller.organizationId, startDate ?? null, endDate ?? null]
    );

    const conflicts: Array<{ id: string; team_member_id: string; start_date: string; end_date: string; conflicting_tasks_count: number }> = [];
    for (const row of leaves.rows) {
      const leave = await loadLeave(db as unknown as PoolClient, row.id);
      if (!leave) continue;
      const count = await countConflictingTasks(db as unknown as PoolClient, leave);
      if (count > 0) {
        conflicts.push({
          id: leave.id,
          team_member_id: leave.teamMemberId,
          start_date: leave.startDate,
          end_date: leave.endDate,
          conflicting_tasks_count: count,
        });
      }
    }
    return res.status(200).send(new ServerResponse(true, conflicts));
  }

  /** The tasks a leave affects and the options for each. Owner/Admin only. */
  @HandleExceptions()
  public static async getAffectedTasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const auth = await authorize(req, res, db as unknown as PoolClient, req.params.id);
    if (!auth) return res;
    const { leave } = auth;

    const client = await db.connect();
    try {
      if (leave.status !== "pending" && leave.status !== "approved") {
        return fail(res, 409, `A ${leave.status} time off has no tasks to resolve`);
      }

      const { input, result } = await loadLeaveContext(client, leave);
      const memberRow = await client.query(
        `SELECT name, avatar_url FROM team_member_info_view WHERE team_member_id = $1`,
        [leave.teamMemberId]
      );
      const detail = await client.query(`SELECT reason, type FROM member_time_off WHERE id = $1`, [leave.id]);

      return res.status(200).send(
        new ServerResponse(true, {
          leave: {
            id: leave.id,
            member: {
              id: leave.teamMemberId,
              name: memberRow.rows[0]?.name ?? "",
              avatar: memberRow.rows[0]?.avatar_url ?? null,
            },
            start_date: leave.startDate,
            end_date: leave.endDate,
            is_full_day: leave.isFullDay,
            hours_off: leave.hoursOff,
            type: detail.rows[0]?.type ?? null,
            reason: detail.rows[0]?.reason ?? null,
            status: leave.status,
            revision: leave.revision,
          },
          today: input.today,
          ...result,
        })
      );
    } finally {
      client.release();
    }
  }

  /**
   * Approve a pending request and resolve its tasks, in ONE transaction: if any choice cannot be
   * applied, nothing changes (the request stays pending, no task is touched).
   */
  @HandleExceptions()
  public static async approve(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const note = parseNote(req.body?.note, false);
    if ("error" in note) return fail(res, 400, note.error);
    const parsed = parseResolutions(req.body?.resolutions);
    if ("error" in parsed) return fail(res, 400, parsed.error);
    const actorId = req.user?.id as string;

    const caller = await TimeOffController.getCaller(req.user);
    if (!caller || !caller.isApprover) return fail(res, 403, "Only an Owner or Admin can approve time off");
    const reviewedRevision = parseRevision(req.body?.revision);
    if (!reviewedRevision) return fail(res, 400, "revision is required: approve the request version you reviewed");

    let outcome: Approved | Failure;
    try {
      outcome = await withTransaction(client =>
        TimeOffApprovalController.approveInTransaction(client, req, caller, parsed.choices, note.note, reviewedRevision)
      );
    } catch (error) {
      const handled = TimeOffApprovalController.handleKnownError(res, error);
      if (handled) return handled;
      throw error;
    }
    if ("status" in outcome) return fail(res, outcome.status, outcome.message);

    // After COMMIT: nothing below can undo the approval.
    const leave = outcome.leave;
    await deliverAfterCommit([
      () => publishAssigneeChanges(outcome.events, actorId),
      async () =>
        notifyRequesterOfDecision({
          requesterUserId: leave.requestedBy,
          deciderUserId: actorId,
          teamId: await teamOfMember(leave.teamMemberId, caller.actor.active_team),
          decision: "approved",
          startDate: leave.startDate,
          endDate: leave.endDate,
          note: note.note,
        }),
      () => publishTimeOffChange({ kind: "decided", timeOffId: leave.id }),
    ]);

    return res.status(200).send(
      new ServerResponse(
        true,
        { time_off: outcome.timeOff, resolutions: outcome.resolutions, warnings: outcome.warnings },
        "Time off approved"
      )
    );
  }

  private static async approveInTransaction(
    client: PoolClient,
    req: IWorkLenzRequest,
    caller: ICaller,
    choices: ResolutionChoice[],
    note: string | null,
    reviewedRevision: string
  ): Promise<Approved | Failure> {
    const leave = await loadLeave(client, req.params.id, true);
    if (!leave || leave.organizationId !== caller.organizationId) {
      return { status: 404, message: "Time-off entry not found" };
    }
    if (leave.status !== "pending") {
      return { status: 409, message: `This request is already ${leave.status}.` };
    }
    // The row is locked: what is compared here is what gets approved. An edit that landed after the
    // approver opened the request (dates, hours, type) changes the revision and must be reviewed again.
    if (leave.revision !== reviewedRevision) {
      return { status: 409, message: "This request was changed after you opened it. Reload it and review the new version." };
    }

    const applied = await applyResolutions(client, {
      leave,
      choices,
      actor: { userId: req.user?.id as string, session: req.user },
      mode: "approve",
    });

    await client.query(
      `UPDATE member_time_off
       SET status = 'approved', decided_by = $2::uuid, decided_at = CURRENT_TIMESTAMP,
           decision_note = $3, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [leave.id, req.user?.id, note]
    );
    const row = await rowAfterDecision(leave.id, client);
    return { leave, timeOff: row.rows[0], ...applied };
  }

  /** Reject a pending request. The note is required (it tells the requester why). */
  @HandleExceptions()
  public static async reject(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const note = parseNote(req.body?.note, true);
    if ("error" in note) return fail(res, 400, note.error);
    const actorId = req.user?.id as string;

    const auth = await authorize(req, res, db as unknown as PoolClient, req.params.id);
    if (!auth) return res;
    const { caller, leave } = auth;

    // The status in the WHERE clause is the guard against two approvers deciding at once.
    const result = await db.query(
      `UPDATE member_time_off
       SET status = 'rejected', decided_by = $2::uuid, decided_at = CURRENT_TIMESTAMP,
           decision_note = $3, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND status = 'pending'
       RETURNING id`,
      [leave.id, actorId, note.note]
    );
    if (result.rows.length === 0) {
      return fail(res, 409, "This request was already decided. Reload and check its status.");
    }

    await deliverAfterCommit([
      async () =>
        notifyRequesterOfDecision({
          requesterUserId: leave.requestedBy,
          deciderUserId: actorId,
          teamId: await teamOfMember(leave.teamMemberId, caller.actor.active_team),
          decision: "rejected",
          startDate: leave.startDate,
          endDate: leave.endDate,
          note: note.note,
        }),
      () => publishTimeOffChange({ kind: "decided", timeOffId: leave.id }),
    ]);

    let decided: unknown = { id: leave.id, status: "rejected" };
    try {
      decided = (await rowAfterDecision(leave.id, db as unknown as PoolClient)).rows[0] ?? decided;
    } catch (error) {
      log_error(error);
    }
    return res.status(200).send(new ServerResponse(true, decided, "Time off rejected"));
  }

  /** Resolve (or re-resolve) the tasks of an already approved leave. The status does not change. */
  @HandleExceptions()
  public static async resolve(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const parsed = parseResolutions(req.body?.resolutions);
    if ("error" in parsed) return fail(res, 400, parsed.error);
    const actorId = req.user?.id as string;

    const caller = await TimeOffController.getCaller(req.user);
    if (!caller || !caller.isApprover) return fail(res, 403, "Only an Owner or Admin can resolve tasks");

    let outcome: Failure | Awaited<ReturnType<typeof applyResolutions>>;
    try {
      outcome = await withTransaction(async client => {
        const leave = await loadLeave(client, req.params.id, true);
        if (!leave || leave.organizationId !== caller.organizationId) {
          return { status: 404, message: "Time-off entry not found" };
        }
        if (leave.status !== "approved") {
          return { status: 409, message: "Only an approved time off can have its tasks resolved." };
        }
        const reviewed = parseRevision(req.body?.revision);
        if (reviewed && reviewed !== leave.revision) {
          return { status: 409, message: "This time off was changed after you opened it. Reload it and review the new version." };
        }
        return applyResolutions(client, {
          leave,
          choices: parsed.choices,
          actor: { userId: actorId, session: req.user },
          mode: "resolve",
        });
      });
    } catch (error) {
      const handled = TimeOffApprovalController.handleKnownError(res, error);
      if (handled) return handled;
      throw error;
    }
    if ("status" in outcome) return fail(res, outcome.status, outcome.message);

    await deliverAfterCommit([
      () => publishAssigneeChanges(outcome.events, actorId),
      () => publishTimeOffChange({ kind: "decided", timeOffId: req.params.id }),
    ]);
    return res.status(200).send(
      new ServerResponse(true, { resolutions: outcome.resolutions, warnings: outcome.warnings }, "Tasks resolved")
    );
  }

  /** What cancelling an approved leave would do to the members a partial reassign added (Q17). */
  @HandleExceptions()
  public static async getCancelPreview(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const auth = await authorize(req, res, db as unknown as PoolClient, req.params.id);
    if (!auth) return res;

    const client = await db.connect();
    try {
      const added = auth.leave.status === "approved" ? await loadAddedMembers(client, auth.leave.id) : [];
      return res.status(200).send(
        new ServerResponse(true, {
          added_members: added.map(row => ({
            task_id: row.task_id,
            task_name: row.task_name,
            member_id: row.member_id,
            member_name: row.member_name,
            has_logged_time: row.has_logged_time,
            // Checked by default unless they have logged time: then they must stay.
            remove_by_default: !row.has_logged_time,
          })),
        })
      );
    } finally {
      client.release();
    }
  }
}
