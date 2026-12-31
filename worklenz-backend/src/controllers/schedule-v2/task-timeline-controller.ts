import { loadTaskAdjustments } from "../../services/time-off/time-off-resolution.service";
import db from "../../config/db";
import HandleExceptions from "../../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import WorklenzControllerBase from "../worklenz-controller-base";
import { getColor } from "../../shared/utils";
import { SocketEvents } from "../../socket.io/events";
import { IO } from "../../shared/io";
import { buildPrivilegedWorkspaceRoleExemptSql } from "../../shared/assignee-task-scope";

// Subtasks (no longer excluded — see getTasksForTimeline) roughly double the row
// count a given filter window returns compared to top-level tasks alone, so this is
// raised from the original 5000 to preserve the same practical headroom.
const TASK_TIMELINE_ROW_LIMIT = 10000;

interface ITaskTimelineFilters {
    startDate?: string;
    endDate?: string;
    memberId?: string;
    projectId?: string;
    statusId?: string;
    priorityId?: string;
    clientName?: string;
}

export default class TaskTimelineController extends WorklenzControllerBase {
    /**
     * Get tasks for timeline view with assignees, dates, and project info
     * Supports filtering by date range, member, project, status, and priority
     */
    @HandleExceptions()
    public static async getTasksForTimeline(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { startDate, endDate, memberId, projectId, statusId, priorityId, clientName } = req.query as ITaskTimelineFilters;

        // verifyNonGuestPlannerAccess only rejects guests. A direct GET must not
        // return every team task on that basis. Owner, Admin, and Team Lead (by
        // role name — Team Lead no longer has admin_role) may see the team.
        // Every other role stays inside projects they belong to.
        const userId = req.user?.id;
        const teamId = req.user?.team_id;
        if (!userId || !teamId) {
            return res.status(401).send(new ServerResponse(false, null, "Authentication required"));
        }

        const params: any[] = [teamId, userId];
        let paramIndex = 3;

        let whereClause = `WHERE p.team_id = $1 AND t.archived = false
            AND (
                ${buildPrivilegedWorkspaceRoleExemptSql("$2::UUID")}
                OR is_member_of_project(p.id, $2::UUID, $1::UUID)
            )`;

        if (startDate) {
            whereClause += ` AND (t.end_date >= $${paramIndex} OR t.end_date IS NULL)`;
            params.push(startDate);
            paramIndex++;
        }

        if (endDate) {
            whereClause += ` AND (t.start_date <= $${paramIndex} OR t.start_date IS NULL)`;
            params.push(endDate);
            paramIndex++;
        }

        // Parse comma-separated member IDs
        if (memberId) {
            const memberIds = memberId.split(',').filter(id => id.trim());
            if (memberIds.length > 0) {
                const placeholders = memberIds.map(() => `$${paramIndex++}`).join(',');
                whereClause += ` AND ta.team_member_id IN (${placeholders})`;
                params.push(...memberIds);
            }
        }

        // Parse comma-separated project IDs
        if (projectId) {
            const projectIds = projectId.split(',').filter(id => id.trim());
            if (projectIds.length > 0) {
                const placeholders = projectIds.map(() => `$${paramIndex++}`).join(',');
                whereClause += ` AND t.project_id IN (${placeholders})`;
                params.push(...projectIds);
            }
        }

        if (req.plannerVisibleProjectIds) {
            whereClause += ` AND t.project_id = ANY($${paramIndex++}::UUID[])`;
            params.push(req.plannerVisibleProjectIds);
        }

        // Parse comma-separated status IDs
        if (statusId) {
            const statusIds = statusId.split(',').filter(id => id.trim());
            if (statusIds.length > 0) {
                const placeholders = statusIds.map(() => `$${paramIndex++}`).join(',');
                whereClause += ` AND t.status_id IN (${placeholders})`;
                params.push(...statusIds);
            }
        }

        // Parse comma-separated priority IDs
        if (priorityId) {
            const priorityIds = priorityId.split(',').filter(id => id.trim());
            if (priorityIds.length > 0) {
                const placeholders = priorityIds.map(() => `$${paramIndex++}`).join(',');
                whereClause += ` AND t.priority_id IN (${placeholders})`;
                params.push(...priorityIds);
            }
        }

        // Parse comma-separated client names
        if (clientName) {
            const clientNames = clientName.split(',').filter(name => name.trim());
            if (clientNames.length > 0) {
                const placeholders = clientNames.map(() => `$${paramIndex++}`).join(',');
                whereClause += ` AND p.client_id IN (SELECT id FROM clients WHERE deleted_at IS NULL AND name IN (${placeholders}))`;
                params.push(...clientNames);
            }
        }

        const query = `
            SELECT 
                t.id,
                t.name,
                t.start_date,
                t.end_date,
                t.parent_task_id,
                t.project_id,
                t.done,
                t.total_minutes::int AS total_minutes,
                p.name AS project_name,
                p.color_code AS project_color,
                ts.id AS status_id,
                ts.name AS status_name,
                ts.color_code AS status_color,
                stsc.is_done AS is_done_status,
                tp.id AS priority_id,
                tp.name AS priority_name,
                tp.color_code AS priority_color,
                (SELECT pp.name FROM project_phases pp WHERE pp.id = (SELECT tph.phase_id FROM task_phase tph WHERE tph.task_id = t.id LIMIT 1)) AS phase_name,
                (SELECT pp.color_code FROM project_phases pp WHERE pp.id = (SELECT tph.phase_id FROM task_phase tph WHERE tph.task_id = t.id LIMIT 1)) AS phase_color,
                (SELECT pt.name FROM tasks pt WHERE pt.id = t.parent_task_id) AS parent_task_name,
                COALESCE(
                    (SELECT json_agg(json_build_object(
                        'id', tm.id,
                        'user_id', u.id,
                        'name', u.name,
                        'email', u.email,
                        'avatar_url', u.avatar_url
                    ))
                    FROM tasks_assignees ta2
                    JOIN team_members tm ON ta2.team_member_id = tm.id
                    JOIN users u ON tm.user_id = u.id
                    WHERE ta2.task_id = t.id),
                    '[]'::json
                ) AS assignees,
                -- Invited members have no user row, so they are not in the assignees list, but they hold a
                -- share of the hours and can receive covered ones.
                COALESCE(
                    (SELECT json_agg(tm3.id)
                    FROM tasks_assignees ta3
                    JOIN team_members tm3 ON ta3.team_member_id = tm3.id
                    WHERE ta3.task_id = t.id AND tm3.user_id IS NULL),
                    '[]'::json
                ) AS unlisted_assignee_ids,
                COALESCE(
                    (SELECT COUNT(*) FROM tasks st WHERE st.parent_task_id = t.id AND st.archived = false),
                    0
                ) AS subtask_count,
                COALESCE(
                    (SELECT COUNT(*) FROM tasks st 
                     JOIN task_statuses sts ON st.status_id = sts.id
                     JOIN sys_task_status_categories stsc2 ON sts.category_id = stsc2.id
                     WHERE st.parent_task_id = t.id AND st.archived = false AND stsc2.is_done = true),
                    0
                ) AS completed_subtask_count
            FROM tasks t
            JOIN projects p ON t.project_id = p.id
            JOIN task_statuses ts ON t.status_id = ts.id
            LEFT JOIN sys_task_status_categories stsc ON ts.category_id = stsc.id
            JOIN task_priorities tp ON t.priority_id = tp.id
            LEFT JOIN tasks_assignees ta ON t.id = ta.task_id
            ${whereClause}
            GROUP BY t.id, p.id, p.name, p.color_code, ts.id, ts.name, ts.color_code, stsc.is_done, tp.id, tp.name, tp.color_code
            ORDER BY t.start_date ASC NULLS LAST, t.name ASC
            LIMIT ${TASK_TIMELINE_ROW_LIMIT + 1}
        `;

        const result = await db.query(query, params);

        // Fetching one row past the limit lets truncation be detected precisely
        // (vs. a guess from result.rows.length === LIMIT) without a separate COUNT(*).
        const truncated = result.rows.length > TASK_TIMELINE_ROW_LIMIT;
        const rows = truncated ? result.rows.slice(0, TASK_TIMELINE_ROW_LIMIT) : result.rows;

        // What approved time off changed on these tasks (cover, redistribute, reassign for leave days),
        // so the Planner's per-day hours follow the same rules as the approval flow.
        const adjustments = await loadTaskAdjustments(db, rows.map((row: { id: string }) => row.id));
        for (const row of rows as Array<Record<string, unknown>>) {
            const extra = adjustments.get(row.id as string);
            if (extra?.adjustments.length) row.time_off_adjustments = extra.adjustments;
            if (extra?.leaveDayOnlyAssigneeIds.length) row.leave_day_only_assignee_ids = extra.leaveDayOnlyAssigneeIds;
        }

        return res.status(200).send(new ServerResponse(
            true,
            rows,
            truncated
                ? `Showing the first ${TASK_TIMELINE_ROW_LIMIT} tasks for this range — narrow your filters (project, member, status, or date range) to see the rest.`
                : null
        ));
    }

    /**
     * Update task start and end dates (for drag-drop functionality)
     */
    @HandleExceptions()
    public static async updateTaskDates(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { taskId } = req.params;
        const { start_date, end_date } = req.body;

        // Validate date range
        if (start_date && end_date && new Date(end_date) < new Date(start_date)) {
            return res.status(400).send(new ServerResponse(false, null, "End date must be after start date"));
        }

        // Update task dates
        const updateQuery = `
            UPDATE tasks 
            SET start_date = $1, 
                end_date = $2, 
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $3
            RETURNING id, name, start_date, end_date, project_id
        `;

        const result = await db.query(updateQuery, [start_date || null, end_date || null, taskId]);

        if (result.rows.length === 0) {
            return res.status(404).send(new ServerResponse(false, null, "Task not found"));
        }

        const updatedTask = result.rows[0];

        // Emit Socket.IO event for real-time updates
        const io = IO.getInstance();
        if (io) {
            io.to(updatedTask.project_id).emit(
                SocketEvents.TASK_START_DATE_CHANGE.toString(),
                {
                    task_id: taskId,
                    start_date: start_date,
                    end_date: end_date,
                    project_id: updatedTask.project_id
                }
            );
        }

        // Log activity
        await TaskTimelineController.logTaskDateChange(taskId, req.user?.id, start_date, end_date);

        return res.status(200).send(new ServerResponse(true, updatedTask, "Task dates updated successfully"));
    }

    /**
     * Get scheduling conflicts for a task
     */
    @HandleExceptions()
    public static async getTaskConflicts(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { taskId } = req.params;

        // Get task details with assignees
        const taskQuery = `
            SELECT 
                t.id,
                t.start_date,
                t.end_date,
                COALESCE(
                    (SELECT json_agg(ta.team_member_id)
                     FROM tasks_assignees ta
                     WHERE ta.task_id = t.id),
                    '[]'::json
                ) AS assignee_ids
            FROM tasks t
            WHERE t.id = $1
        `;

        const taskResult = await db.query(taskQuery, [taskId]);

        if (taskResult.rows.length === 0) {
            return res.status(404).send(new ServerResponse(false, null, "Task not found"));
        }

        const task = taskResult.rows[0];
        const conflicts: any[] = [];

        if (!task.start_date || !task.end_date || !task.assignee_ids?.length) {
            return res.status(200).send(new ServerResponse(true, { conflicts: [] }));
        }

        // Check for time-off conflicts
        const timeOffQuery = `
            SELECT 
                mto.id,
                mto.team_member_id,
                mto.start_date,
                mto.end_date,
                mto.reason,
                u.name AS member_name
            FROM member_time_off mto
            JOIN team_members tm ON mto.team_member_id = tm.id
            JOIN users u ON tm.user_id = u.id
            WHERE mto.team_member_id = ANY($1::uuid[])
            AND mto.status = 'approved'
            AND mto.start_date::date <= $3::timestamptz::date
            AND mto.end_date::date >= $2::timestamptz::date
        `;

        const timeOffResult = await db.query(timeOffQuery, [
            task.assignee_ids,
            task.start_date,
            task.end_date
        ]);

        for (const timeOff of timeOffResult.rows) {
            conflicts.push({
                type: 'time-off',
                severity: 'high',
                message: `${timeOff.member_name} has time-off from ${new Date(timeOff.start_date).toLocaleDateString()} to ${new Date(timeOff.end_date).toLocaleDateString()}`,
                details: timeOff
            });
        }

        // Check for overallocation (multiple tasks same assignee same time)
        const overallocationQuery = `
            SELECT 
                t.id AS task_id,
                t.name AS task_name,
                t.start_date,
                t.end_date,
                ta.team_member_id,
                u.name AS member_name
            FROM tasks t
            JOIN tasks_assignees ta ON t.id = ta.task_id
            JOIN team_members tm ON ta.team_member_id = tm.id
            JOIN users u ON tm.user_id = u.id
            WHERE ta.team_member_id = ANY($1::uuid[])
            AND t.id != $2
            AND t.archived = false
            AND (
                (t.start_date <= $3 AND t.end_date >= $3)
                OR (t.start_date <= $4 AND t.end_date >= $4)
                OR (t.start_date >= $3 AND t.end_date <= $4)
            )
        `;

        const overallocationResult = await db.query(overallocationQuery, [
            task.assignee_ids,
            taskId,
            task.start_date,
            task.end_date
        ]);

        for (const overlap of overallocationResult.rows) {
            conflicts.push({
                type: 'overallocation',
                severity: 'medium',
                message: `${overlap.member_name} is also assigned to "${overlap.task_name}" during this period`,
                details: overlap
            });
        }

        return res.status(200).send(new ServerResponse(true, { conflicts }));
    }

    /**
     * Log task date change activity
     */
    private static async logTaskDateChange(
        taskId: string,
        userId: string | undefined,
        startDate: string | null,
        endDate: string | null
    ): Promise<void> {
        if (!userId) return;

        try {
            const logQuery = `
                INSERT INTO task_activity_logs (task_id, user_id, attribute_type, log, created_at)
                VALUES ($1, $2, 'dates', $3, CURRENT_TIMESTAMP)
            `;

            const logMessage = `Updated task dates: ${startDate ? new Date(startDate).toLocaleDateString() : 'none'} - ${endDate ? new Date(endDate).toLocaleDateString() : 'none'}`;

            await db.query(logQuery, [taskId, userId, logMessage]);
        } catch (error) {
            console.error('Failed to log task date change:', error);
        }
    }
}
