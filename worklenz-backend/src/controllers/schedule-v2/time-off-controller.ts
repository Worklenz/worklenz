import db from "../../config/db";
import HandleExceptions from "../../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import WorklenzControllerBase from "../worklenz-controller-base";
import { log_error } from "../../shared/utils";
import {
    notifyApproversOfRequest,
    notifyMemberOnTheirBehalfForLeave,
    publishTimeOffChange,
    snapshotTimeOff,
} from "../../services/time-off/time-off-notifications.service";
import {
    countConflictingTasks,
    deactivateStaleResolutions,
    loadLeave,
    removeAddedMembers,
} from "../../services/time-off/time-off-resolution.service";
import { publishAssigneeChanges } from "../../services/tasks/apply-task-assignee-change";
import { withTransaction } from "../../shared/with-transaction";
import type { PoolClient } from "pg";

type TimeOffStatus = "pending" | "approved" | "rejected" | "cancelled";

/** Time-off requests one non-approver may create per hour (each one notifies every approver). */
const MAX_REQUESTS_PER_HOUR = 5;

const TIME_OFF_STATUSES: readonly TimeOffStatus[] = ["pending", "approved", "rejected", "cancelled"];

interface ITimeOffFilters {
    teamMemberId?: string;
    startDate?: string;
    endDate?: string;
    activeTeamOnly?: string;
    /** Comma separated statuses, or "all". Defaults to approved only. */
    status?: string;
}

interface ITimeOffBody {
    team_member_id: string;
    start_date: string;
    end_date: string;
    reason?: string;
    is_full_day?: boolean;
    hours_off?: number | null;
    timezone?: string | null;
    type?: "vacation" | "sick" | "personal" | "other" | null;
}

export interface ICaller {
    organizationId: string;
    actor: {
        active_team: string;
        actor_team_member_id: string;
        role_name: string;
        is_admin: boolean;
    };
    /** Owner or Admin: the only people who see everyone's time off and decide requests. */
    isApprover: boolean;
}

// Time off covers calendar days, but the columns are timestamps. Return plain dates so the
// browser does not move them to the previous day in timezones behind the database.
const dateColumn = (column: "start_date" | "end_date", prefix = "") =>
    `TO_CHAR(${prefix}${column}, 'YYYY-MM-DD') AS ${column}`;

/** The columns every endpoint returns for a time-off row. */
const rowColumns = (prefix = "") => `
    ${prefix}id, ${prefix}team_member_id, ${dateColumn("start_date", prefix)}, ${dateColumn("end_date", prefix)},
    ${prefix}reason, ${prefix}is_full_day, ${prefix}hours_off, ${prefix}timezone, ${prefix}type,
    ${prefix}status, ${prefix}requested_by, ${prefix}decided_by, ${prefix}decided_at, ${prefix}decision_note`;

/** `YYYY-MM-DD` of a real calendar day, taken from the start of the string. Anything else is null. */
const toDateOnly = (value: unknown): string | null => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
    const day = value.slice(0, 10);
    const parsed = new Date(`${day}T00:00:00Z`);
    return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day ? null : day;
};

/** Statuses to list. Only whitelisted names are ever put into SQL. Default: approved only. */
const parseStatusFilter = (raw?: string): TimeOffStatus[] | null => {
    if (raw === undefined || raw === "") return ["approved"];
    if (raw === "all") return [...TIME_OFF_STATUSES];
    const requested = raw.split(",").map(item => item.trim()).filter(Boolean);
    if (!requested.length || requested.some(item => !TIME_OFF_STATUSES.includes(item as TimeOffStatus))) {
        return null;
    }
    return Array.from(new Set(requested)) as TimeOffStatus[];
};

// Not isOrgOwnerOrAdmin: it trusts session is_admin, which is roles.admin_role and is TRUE for Team Leads.
const isTimeOffApprover = (user: IWorkLenzRequest["user"], actorIsAdmin: boolean): boolean =>
    Boolean(user?.owner || actorIsAdmin);

export default class TimeOffController extends WorklenzControllerBase {
    private static async getOrganizationId(userId?: string, ownerId?: string): Promise<string | null> {
        const orgResult = await db.query(
            `SELECT id FROM organizations WHERE user_id = $1 LIMIT 1`,
            [ownerId || userId]
        );

        return orgResult.rows[0]?.id || null;
    }

    private static async getActorContext(userId?: string, teamId?: string | null): Promise<ICaller["actor"] | null> {
        // Bound to the session team (the one that produced owner_id), never the live
        // users.active_team, so a team switch between the two reads cannot mix organizations.
        if (!userId || !teamId) return null;

        const result = await db.query(
            `
            SELECT
                $2::uuid AS active_team,
                tm.id AS actor_team_member_id,
                COALESCE(r.name, 'Member') AS role_name,
                -- By role name, never roles.admin_role: Team Lead rows carry admin_role = TRUE too.
                COALESCE(LOWER(r.name) IN ('owner', 'admin'), FALSE) AS is_admin
            FROM users u
            LEFT JOIN team_members tm ON tm.user_id = u.id AND tm.team_id = $2 AND tm.active = TRUE
            LEFT JOIN roles r ON r.id = tm.role_id
            WHERE u.id = $1
            LIMIT 1
            `,
            [userId, teamId]
        );

        return result.rows[0] || null;
    }

    /** Organization + acting team member of the caller. Null when either is missing. */
    public static async getCaller(user: IWorkLenzRequest["user"]): Promise<ICaller | null> {
        if (!user?.id) return null;

        const organizationId = await TimeOffController.getOrganizationId(user.id, user.owner_id);
        if (!organizationId) return null;

        const actor = await TimeOffController.getActorContext(user.id, user.team_id);
        if (!actor?.actor_team_member_id) return null;

        return { organizationId, actor, isApprover: isTimeOffApprover(user, actor.is_admin) };
    }

    private static validateTimeOffPayload(payload: {
        is_full_day?: boolean;
        hours_off?: number | null;
        type?: string | null;
    }): string | null {
        const allowedTypes = new Set(["vacation", "sick", "personal", "other"]);
        const isFullDay = payload.is_full_day !== false;
        const hoursOff = payload.hours_off;

        if (payload.type && !allowedTypes.has(payload.type)) {
            return "Invalid time-off type";
        }

        if (!isFullDay) {
            if (hoursOff == null || Number.isNaN(Number(hoursOff)) || Number(hoursOff) <= 0) {
                return "hours_off is required and must be greater than 0 for partial-day time-off";
            }
        }

        if (hoursOff != null && (Number(hoursOff) <= 0 || Number(hoursOff) > 24)) {
            return "hours_off must be between 0 and 24";
        }

        return null;
    }

    private static async isMemberInOrganization(
        teamMemberId: string,
        organizationId: string
    ): Promise<boolean> {
        const result = await db.query(
            `
            SELECT 1
            FROM team_members tm
            JOIN teams t ON t.id = tm.team_id
            WHERE tm.id = $1 AND t.organization_id = $2
            LIMIT 1
            `,
            [teamMemberId, organizationId]
        );

        return result.rows.length > 0;
    }

    /**
     * Whether the caller may see or request time off for `targetTeamMemberId`.
     *
     * Only Owner and Admin reach other members. Everyone else, Team Leads and the Project Manager
     * access level included, reaches only their own team member. Rights never leave the caller's
     * own organization.
     */
    public static async canAccessTargetMember(caller: ICaller, targetTeamMemberId: string): Promise<boolean> {
        if (!targetTeamMemberId) return false;

        if (!(await TimeOffController.isMemberInOrganization(targetTeamMemberId, caller.organizationId))) {
            return false;
        }

        return caller.isApprover || caller.actor.actor_team_member_id === targetTeamMemberId;
    }

    /**
     * An existing pending or approved entry of the member that touches the given days.
     * Rejected and cancelled entries never block a new request.
     */
    private static async findOverlap(
        teamMemberId: string,
        startDate: string,
        endDate: string,
        excludeId?: string,
        client: Pick<PoolClient, "query"> = db as unknown as PoolClient
    ): Promise<boolean> {
        const params: unknown[] = [teamMemberId, startDate, endDate];
        let exclude = "";
        if (excludeId) {
            params.push(excludeId);
            exclude = " AND id <> $4";
        }

        const result = await client.query(
            `
            SELECT id FROM member_time_off
            WHERE team_member_id = $1
            AND status IN ('pending', 'approved')
            AND start_date::DATE <= $3::DATE
            AND end_date::DATE >= $2::DATE${exclude}
            LIMIT 1
            `,
            params
        );

        return result.rows.length > 0;
    }

    /**
     * Get time-off entries.
     *
     * Owner and Admin see everyone's; everyone else, Team Leads included, only their own.
     * Without `status` only approved rows are returned, so existing callers never see requests
     * that are still waiting for a decision. Pass `status=pending,approved`, or `status=all`.
     */
    @HandleExceptions()
    public static async getTimeOff(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { teamMemberId, startDate, endDate, activeTeamOnly, status } = req.query as ITimeOffFilters;

        const statuses = parseStatusFilter(status);
        if (!statuses) {
            return res.status(400).send(new ServerResponse(false, null, "status must be all, or a comma separated list of pending, approved, rejected, cancelled"));
        }

        const params: any[] = [];
        let paramIndex = 1;

        const organizationId = await TimeOffController.getOrganizationId(req.user?.id, req.user?.owner_id);
        if (!organizationId) {
            return res.status(404).send(new ServerResponse(false, null, "Organization not found"));
        }

        params.push(organizationId);
        paramIndex++;

        let whereClause = `WHERE mto.organization_id = $1`;
        // Bound as a parameter (not inlined) so the request's status value never reaches the SQL text.
        whereClause += ` AND mto.status = ANY($${paramIndex}::text[])`;
        params.push(statuses);
        paramIndex++;

        const actor = await TimeOffController.getActorContext(req.user?.id, req.user?.team_id);
        if (!actor?.actor_team_member_id) {
            return res.status(400).send(new ServerResponse(false, null, "Missing team member context"));
        }
        const caller: ICaller = { organizationId, actor, isApprover: isTimeOffApprover(req.user, actor.is_admin) };

        if (teamMemberId) {
            const canView = await TimeOffController.canAccessTargetMember(caller, teamMemberId);
            if (!canView) {
                return res.status(403).send(new ServerResponse(false, null, "You do not have permission to view this member's time-off"));
            }
            whereClause += ` AND mto.team_member_id = $${paramIndex}`;
            params.push(teamMemberId);
            paramIndex++;
        } else if (!caller.isApprover) {
            // Everyone but Owner/Admin, Team Leads included, sees only their own time off.
            whereClause += ` AND mto.team_member_id = $${paramIndex}`;
            params.push(actor.actor_team_member_id);
            paramIndex++;
        }

        if (activeTeamOnly === "true") {
            whereClause += ` AND tm.team_id = $${paramIndex} AND tm.active = TRUE`;
            params.push(actor.active_team);
            paramIndex++;
        }

        if (startDate) {
            whereClause += ` AND mto.end_date >= $${paramIndex}`;
            params.push(startDate);
            paramIndex++;
        }

        if (endDate) {
            whereClause += ` AND mto.start_date <= $${paramIndex}`;
            params.push(endDate);
            paramIndex++;
        }

        const query = `
            SELECT
                mto.id,
                mto.team_member_id,
                ${dateColumn("start_date", "mto.")},
                ${dateColumn("end_date", "mto.")},
                mto.reason,
                mto.is_full_day,
                mto.hours_off,
                mto.timezone,
                mto.type,
                mto.created_at,
                mto.status,
                mto.requested_by,
                mto.decided_by,
                mto.decided_at,
                mto.decision_note,
                (mto.status = 'pending' AND mto.start_date::DATE < CURRENT_DATE) AS is_overdue,
                u.name AS member_name,
                u.email AS member_email,
                u.avatar_url AS member_avatar,
                ru.name AS requested_by_name,
                du.name AS decided_by_name
            FROM member_time_off mto
            JOIN team_members tm ON mto.team_member_id = tm.id
            JOIN users u ON tm.user_id = u.id
            LEFT JOIN users ru ON ru.id = mto.requested_by
            LEFT JOIN users du ON du.id = mto.decided_by
            ${whereClause}
            ORDER BY mto.start_date DESC
        `;

        const result = await db.query(query, params);

        return res.status(200).send(new ServerResponse(true, result.rows));
    }

    /**
     * Create a time-off entry.
     *
     * Owner/Admin entries (for anyone, themselves included) are approved at once. Everyone else
     * can only create for themselves and the entry waits as `pending`.
     */
    @HandleExceptions()
    public static async createTimeOff(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { team_member_id, reason } = req.body as ITimeOffBody;
        const isFullDay = req.body.is_full_day !== false;
        const hoursOff = req.body.hours_off ?? null;
        const timezone = req.body.timezone ?? null;
        const type = req.body.type ?? null;

        // Validate required fields
        if (!team_member_id || !req.body.start_date || !req.body.end_date) {
            return res.status(400).send(new ServerResponse(false, null, "team_member_id, start_date, and end_date are required"));
        }

        const start_date = toDateOnly(req.body.start_date);
        const end_date = toDateOnly(req.body.end_date);
        if (!start_date || !end_date) {
            return res.status(400).send(new ServerResponse(false, null, "start_date and end_date must be valid YYYY-MM-DD dates"));
        }

        // Equal dates are a valid one-day entry.
        if (end_date < start_date) {
            return res.status(400).send(new ServerResponse(false, null, "End date must be on or after start date"));
        }

        const payloadError = TimeOffController.validateTimeOffPayload({
            is_full_day: isFullDay,
            hours_off: hoursOff,
            type,
        });
        if (payloadError) {
            return res.status(400).send(new ServerResponse(false, null, payloadError));
        }

        const caller = await TimeOffController.getCaller(req.user);
        if (!caller) {
            return res.status(403).send(new ServerResponse(false, null, "You do not have permission to create time-off for this member"));
        }

        const canCreate = await TimeOffController.canAccessTargetMember(caller, team_member_id);
        if (!canCreate) {
            return res.status(403).send(new ServerResponse(false, null, "You do not have permission to create time-off for this member"));
        }

        // Owner/Admin need no approval; everyone else waits for one.
        const status: TimeOffStatus = caller.isApprover ? "approved" : "pending";

        const insertQuery = `
            INSERT INTO member_time_off (
                team_member_id, organization_id, start_date, end_date, reason, created_by,
                is_full_day, hours_off, timezone, type,
                status, requested_by, decided_by, decided_at
            )
            VALUES ($1, $2, $3, $4, $5, $6::UUID, $7, $8, $9, $10, $11::VARCHAR, $6::UUID,
                    CASE WHEN $11::VARCHAR = 'approved' THEN $6::UUID END,
                    CASE WHEN $11::VARCHAR = 'approved' THEN CURRENT_TIMESTAMP END)
            RETURNING ${rowColumns()}, created_at
        `;

        // Serialize overlap check + insert per member so two concurrent requests cannot both pass.
        const createOutcome = await withTransaction(async client => {
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [team_member_id]);
            if (await TimeOffController.findOverlap(team_member_id, start_date, end_date, undefined, client)) {
                return { overlap: true as const };
            }

            // Each non-approver request notifies every Owner/Admin. Cancelled rows are kept, so the
            // requests a user made recently can be counted to stop create/cancel loops from spamming them.
            if (!caller.isApprover) {
                const recent = await client.query(
                    `SELECT COUNT(*)::INT AS total FROM member_time_off
                     WHERE requested_by = $1 AND created_at > NOW() - INTERVAL '1 hour'`,
                    [req.user?.id]
                );
                if ((recent.rows[0]?.total ?? 0) >= MAX_REQUESTS_PER_HOUR) {
                    return { rateLimited: true as const };
                }
            }

            const result = await client.query(insertQuery, [
                team_member_id,
                caller.organizationId,
                start_date,
                end_date,
                reason || null,
                req.user?.id,
                isFullDay,
                isFullDay ? null : Number(hoursOff),
                timezone,
                type,
                status,
            ]);
            return { created: result.rows[0] };
        });

        if ("overlap" in createOutcome) {
            return res.status(400).send(new ServerResponse(false, null, "Time-off period overlaps with an existing entry"));
        }
        if ("rateLimited" in createOutcome) {
            return res.status(429).send(new ServerResponse(false, null, "Too many time-off requests. Try again later."));
        }

        const created = createOutcome.created;

        if (status === "pending") {
            await TimeOffController.notifyAdminsOfRequest(req, caller, team_member_id, start_date, end_date);
        } else {
            // An Owner/Admin added it for someone else: that person is told.
            await notifyMemberOnTheirBehalfForLeave(created.id, { userId: req.user?.id as string, name: req.user?.name ?? "" }, "created");
        }
        await publishTimeOffChange({ kind: status === "pending" ? "requested" : "decided", timeOffId: created.id });

        // An auto-approved leave may collide with tasks: tell the client so it can open the resolve drawer (Q14).
        const body = status === "approved"
            ? { ...created, conflicting_tasks_count: await TimeOffController.conflictCount(created.id) }
            : created;

        return res.status(201).send(new ServerResponse(true, body, status === "pending"
            ? "Time-off request submitted for approval"
            : "Time-off entry created successfully"));
    }

    /**
     * Tasks of the member that still need a decision for this leave. A failure here must not fail the
     * request that was already saved, so it answers null (unknown) instead.
     */
    private static async conflictCount(leaveId: string): Promise<number | null> {
        try {
            const leave = await loadLeave(db as unknown as PoolClient, leaveId);
            return leave ? await countConflictingTasks(db as unknown as PoolClient, leave) : null;
        } catch (error) {
            log_error(error);
            return null;
        }
    }

    /** Looks up the member's team, then notifies the Owners/Admins. Never fails the request. */
    private static async notifyAdminsOfRequest(
        req: IWorkLenzRequest,
        caller: ICaller,
        teamMemberId: string,
        startDate: string,
        endDate: string
    ): Promise<void> {
        try {
            const teamResult = await db.query(`SELECT team_id FROM team_members WHERE id = $1`, [teamMemberId]);
            const teamId = teamResult.rows[0]?.team_id ?? caller.actor.active_team;
            if (!teamId || !req.user?.id) return;

            await notifyApproversOfRequest({
                organizationId: caller.organizationId,
                teamId,
                requesterUserId: req.user.id,
                requesterName: req.user.name ?? "",
                startDate,
                endDate,
            });
        } catch (error) {
            log_error(error);
        }
    }

    /**
     * Update a time-off entry.
     *
     * A member can change only their own pending request. Owner/Admin can change pending and
     * approved entries; rejected and cancelled ones are final (create a new request instead).
     * The status never changes here: use cancel, and (later) approve / reject.
     */
    @HandleExceptions()
    public static async updateTimeOff(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { id } = req.params;
        const { reason, is_full_day, hours_off, timezone, type } = req.body;

        const existingResult = await db.query(
            `SELECT id, team_member_id, status, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                    TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date, is_full_day, hours_off
             FROM member_time_off WHERE id = $1 LIMIT 1`,
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).send(new ServerResponse(false, null, "Time-off entry not found"));
        }
        const existing = existingResult.rows[0];

        const caller = await TimeOffController.getCaller(req.user);
        const canAccess = caller ? await TimeOffController.canAccessTargetMember(caller, existing.team_member_id) : false;
        if (!caller || !canAccess) {
            return res.status(403).send(new ServerResponse(false, null, "You do not have permission to update this time-off entry"));
        }

        if (!caller.isApprover && existing.status !== "pending") {
            return res.status(403).send(new ServerResponse(false, null, "Only a pending request can be changed. Ask an Owner or Admin to change a decided one."));
        }
        if (existing.status === "rejected" || existing.status === "cancelled") {
            return res.status(409).send(new ServerResponse(false, null, `A ${existing.status} entry cannot be changed. Create a new request instead.`));
        }

        let startDate: string = existing.start_date;
        let endDate: string = existing.end_date;
        if (req.body.start_date !== undefined) {
            const parsed = toDateOnly(req.body.start_date);
            if (!parsed) {
                return res.status(400).send(new ServerResponse(false, null, "start_date must be a valid YYYY-MM-DD date"));
            }
            startDate = parsed;
        }
        if (req.body.end_date !== undefined) {
            const parsed = toDateOnly(req.body.end_date);
            if (!parsed) {
                return res.status(400).send(new ServerResponse(false, null, "end_date must be a valid YYYY-MM-DD date"));
            }
            endDate = parsed;
        }

        // Validate the resulting range, also when only one of the two dates was sent.
        if (endDate < startDate) {
            return res.status(400).send(new ServerResponse(false, null, "End date must be on or after start date"));
        }

        const nextIsFullDay = is_full_day === undefined ? existing.is_full_day !== false : !!is_full_day;
        const nextHoursOff = hours_off === undefined ? existing.hours_off : hours_off;

        const payloadError = TimeOffController.validateTimeOffPayload({
            is_full_day: nextIsFullDay,
            hours_off: nextIsFullDay ? null : nextHoursOff,
            type,
        });
        if (payloadError) {
            return res.status(400).send(new ServerResponse(false, null, payloadError));
        }

        // Build dynamic update query
        const updates: string[] = [];
        const params: any[] = [];
        let paramIndex = 1;

        if (req.body.start_date !== undefined) {
            updates.push(`start_date = $${paramIndex}`);
            params.push(startDate);
            paramIndex++;
        }

        if (req.body.end_date !== undefined) {
            updates.push(`end_date = $${paramIndex}`);
            params.push(endDate);
            paramIndex++;
        }

        if (reason !== undefined) {
            updates.push(`reason = $${paramIndex}`);
            params.push(reason);
            paramIndex++;
        }

        if (is_full_day !== undefined) {
            updates.push(`is_full_day = $${paramIndex}`);
            params.push(nextIsFullDay);
            paramIndex++;
        }

        // A full day has no hours: switching to full day clears a previous partial-day value.
        if (nextIsFullDay) {
            if (existing.hours_off !== null || hours_off !== undefined) {
                updates.push(`hours_off = NULL`);
            }
        } else if (hours_off !== undefined) {
            updates.push(`hours_off = $${paramIndex}`);
            params.push(Number(hours_off));
            paramIndex++;
        }

        if (timezone !== undefined) {
            updates.push(`timezone = $${paramIndex}`);
            params.push(timezone);
            paramIndex++;
        }

        if (type !== undefined) {
            updates.push(`type = $${paramIndex}`);
            params.push(type);
            paramIndex++;
        }

        updates.push(`updated_at = CURRENT_TIMESTAMP`);

        params.push(id);
        const idIndex = paramIndex;
        params.push(existing.status);
        const statusIndex = paramIndex + 1;

        // The status in the WHERE clause stops a decision that landed meanwhile from being edited over.
        const updateQuery = `
            UPDATE member_time_off
            SET ${updates.join(', ')}
            WHERE id = $${idIndex} AND status = $${statusIndex}
            RETURNING ${rowColumns()}, updated_at
        `;

        // New dates on an approved leave (Q18): the old choices stop applying. The date change and the
        // retirement of those choices are ONE transaction, and it holds the leave row lock that approve /
        // resolve also take: a resolve either sees the old dates and is retired with them, or waits and
        // sees the new dates. A failure rolls the edit back instead of acknowledging an unreconciled change.
        const outcome = await withTransaction(async client => {
            await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text))`, [existing.team_member_id]);
            // Read the stored range under the lock: the copy read earlier may be stale.
            const locked = await client.query(
                `SELECT status, TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date, TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date
                 FROM member_time_off WHERE id = $1 FOR UPDATE`,
                [id]
            );
            const current = locked.rows[0];
            if (!current || current.status !== existing.status) return { conflict: true as const };

            // Merge the submitted dates with the CURRENT ones and validate the resulting range.
            const lockedStart: string = req.body.start_date !== undefined ? startDate : current.start_date;
            const lockedEnd: string = req.body.end_date !== undefined ? endDate : current.end_date;
            if (lockedEnd < lockedStart) return { invalidRange: true as const };

            if (await TimeOffController.findOverlap(existing.team_member_id, lockedStart, lockedEnd, id, client)) {
                return { overlap: true as const };
            }

            const result = await client.query(updateQuery, params);
            if (result.rows.length === 0) return { conflict: true as const };
            const changed = lockedStart !== current.start_date || lockedEnd !== current.end_date;
            let removalEvents: Awaited<ReturnType<typeof deactivateStaleResolutions>> = [];
            if (result.rows[0].status === "approved" && changed) {
                removalEvents = await deactivateStaleResolutions(client, id, lockedStart, lockedEnd, {
                    userId: req.user?.id as string,
                    session: req.user,
                });
            }
            return { row: result.rows[0], datesChanged: changed, removalEvents };
        });

        if ("invalidRange" in outcome) {
            return res.status(400).send(new ServerResponse(false, null, "End date must be on or after start date"));
        }
        if ("overlap" in outcome) {
            return res.status(400).send(new ServerResponse(false, null, "Time-off period overlaps with an existing entry"));
        }
        if ("conflict" in outcome) {
            return res.status(409).send(new ServerResponse(false, null, "This entry was decided while you were editing it. Reload and try again."));
        }
        const updated = outcome.row;
        const datesChanged = outcome.datesChanged;

        if (outcome.removalEvents.length) {
            await publishAssigneeChanges(outcome.removalEvents, req.user?.id as string);
        }

        await publishTimeOffChange({ kind: "decided", timeOffId: id });
        if (updated.status === "approved" && datesChanged) {
            return res.status(200).send(new ServerResponse(
                true,
                { ...updated, conflicting_tasks_count: await TimeOffController.conflictCount(id) },
                "Time-off entry updated successfully"
            ));
        }

        return res.status(200).send(new ServerResponse(true, updated, "Time-off entry updated successfully"));
    }

    /**
     * Cancel a time-off entry (keeps the row for the audit trail).
     *
     * The requester can cancel their own pending request. Owner/Admin can cancel a pending or an
     * approved one. Rejected and cancelled entries are final.
     */
    @HandleExceptions()
    public static async cancelTimeOff(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { id } = req.params;
        const note = typeof req.body?.note === "string" ? req.body.note.trim() : "";

        if (note.length > 500) {
            return res.status(400).send(new ServerResponse(false, null, "note must be at most 500 characters"));
        }

        const existingResult = await db.query(
            `SELECT id, team_member_id, status FROM member_time_off WHERE id = $1 LIMIT 1`,
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).send(new ServerResponse(false, null, "Time-off entry not found"));
        }
        const existing = existingResult.rows[0];

        const caller = await TimeOffController.getCaller(req.user);
        const canAccess = caller ? await TimeOffController.canAccessTargetMember(caller, existing.team_member_id) : false;
        if (!caller || !canAccess) {
            return res.status(403).send(new ServerResponse(false, null, "You do not have permission to cancel this time-off entry"));
        }

        if (!caller.isApprover && existing.status !== "pending") {
            return res.status(403).send(new ServerResponse(false, null, "You can only cancel your own pending request. Ask an Owner or Admin to cancel an approved one."));
        }
        if (existing.status !== "pending" && existing.status !== "approved") {
            return res.status(409).send(new ServerResponse(false, null, `This entry is already ${existing.status}.`));
        }

        // Members a partial reassign added to tasks (Q17). Only an approved leave has any.
        const removeIds = req.body?.remove_added_member_task_ids;
        if (removeIds !== undefined && (!Array.isArray(removeIds) || removeIds.some((item: unknown) => typeof item !== "string"))) {
            return res.status(400).send(new ServerResponse(false, null, "remove_added_member_task_ids must be an array of task ids"));
        }
        // An approver cancelling an approved leave locks the leave row first, the same lock Resolve
        // takes, and looks for added members under it. Otherwise a Resolve committing between the
        // check and the cancel would leave its new assignee on the task.
        const lockedCancel = existing.status === "approved" && caller.isApprover;

        // An Owner/Admin cancelling is a decision and is recorded as one. A member withdrawing
        // their own request is not.
        const cancelSql = `
            UPDATE member_time_off
            SET status = 'cancelled',
                decided_by = CASE WHEN $3::BOOLEAN THEN $4::UUID ELSE decided_by END,
                decided_at = CASE WHEN $3::BOOLEAN THEN CURRENT_TIMESTAMP ELSE decided_at END,
                decision_note = CASE WHEN $3::BOOLEAN THEN $5 ELSE decision_note END,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 AND status = $2
            RETURNING ${rowColumns()}, updated_at
            `;
        const cancelParams = [id, existing.status, caller.isApprover, req.user?.id, note || null];

        if (lockedCancel) {
            // Taking the members off the tasks and cancelling happen together or not at all.
            const outcome = await withTransaction(async client => {
                const leave = await loadLeave(client, id, true);
                if (!leave || leave.status !== "approved") return null;
                const removal = await removeAddedMembers(client, {
                    leaveId: id,
                    taskIds: removeIds,
                    actorUserId: req.user?.id as string,
                    session: req.user,
                });
                const cancelled = await client.query(cancelSql, cancelParams);
                return cancelled.rows.length ? { row: cancelled.rows[0], ...removal } : null;
            });
            if (!outcome) {
                return res.status(409).send(new ServerResponse(false, null, "This entry was decided while you were cancelling it. Reload and try again."));
            }
            await publishAssigneeChanges(outcome.events, req.user?.id as string);
            await TimeOffController.afterCancel(req, id, caller.isApprover);
            return res.status(200).send(new ServerResponse(true, {
                ...outcome.row,
                removed_task_ids: outcome.events.map(event => event.taskId),
                kept_members: outcome.kept.map(row => ({ task_id: row.task_id, member_id: row.member_id, member_name: row.member_name })),
            }, "Time-off entry cancelled"));
        }

        const result = await db.query(cancelSql, cancelParams);

        if (result.rows.length === 0) {
            return res.status(409).send(new ServerResponse(false, null, "This entry was decided while you were cancelling it. Reload and try again."));
        }

        await TimeOffController.afterCancel(req, id, caller.isApprover);
        return res.status(200).send(new ServerResponse(true, result.rows[0], "Time-off entry cancelled"));
    }

    /** After a cancel is committed: tell the member (when an approver did it for them) and refresh clients. */
    private static async afterCancel(req: IWorkLenzRequest, leaveId: string, byApprover: boolean): Promise<void> {
        if (byApprover) {
            await notifyMemberOnTheirBehalfForLeave(leaveId, { userId: req.user?.id as string, name: req.user?.name ?? "" }, "cancelled");
        }
        await publishTimeOffChange({ kind: "decided", timeOffId: leaveId });
    }

    /**
     * Delete a time-off entry. Owner/Admin only; everyone else cancels instead.
     * An entry whose tasks were resolved on approval is kept for the audit trail: cancel it.
     */
    @HandleExceptions()
    public static async deleteTimeOff(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { id } = req.params;

        const existingResult = await db.query(
            `SELECT id, team_member_id FROM member_time_off WHERE id = $1 LIMIT 1`,
            [id]
        );

        if (existingResult.rows.length === 0) {
            return res.status(404).send(new ServerResponse(false, null, "Time-off entry not found"));
        }

        const targetTeamMemberId = existingResult.rows[0].team_member_id;
        const caller = await TimeOffController.getCaller(req.user);
        const canAccess = caller ? await TimeOffController.canAccessTargetMember(caller, targetTeamMemberId) : false;
        if (!caller || !canAccess || !caller.isApprover) {
            return res.status(403).send(new ServerResponse(false, null, "You do not have permission to delete this time-off entry"));
        }

        const resolutions = await db.query(
            `SELECT 1 FROM time_off_task_resolutions WHERE time_off_id = $1 LIMIT 1`,
            [id]
        );
        if (resolutions.rows.length > 0) {
            return res.status(409).send(new ServerResponse(false, null, "Tasks were resolved for this time off, so it is kept for the record. Cancel it instead."));
        }

        const deleteQuery = `DELETE FROM member_time_off WHERE id = $1 RETURNING id`;

        const snapshot = await snapshotTimeOff(id).catch(() => null);
        const result = await db.query(deleteQuery, [id]);

        if (result.rows.length === 0) {
            return res.status(404).send(new ServerResponse(false, null, "Time-off entry not found"));
        }
        if (snapshot) await publishTimeOffChange({ kind: "decided", timeOffId: id, snapshot: { ...snapshot, status: "cancelled" } });

        return res.status(200).send(new ServerResponse(true, null, "Time-off entry deleted successfully"));
    }

    /**
     * Get time-off summary for all team members in date range.
     *
     * @deprecated No consumer was found. Approved rows only, with the same visibility as getTimeOff
     * (Owner/Admin see everyone, everyone else only themselves). Known quirks, such as how
     * `total_days_off` is computed, are deliberately not fixed.
     */
    @HandleExceptions()
    public static async getTimeOffSummary(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
        const { startDate, endDate } = req.query as { startDate?: string; endDate?: string };

        if (!startDate || !endDate) {
            return res.status(400).send(new ServerResponse(false, null, "startDate and endDate are required"));
        }

        const organizationId = await TimeOffController.getOrganizationId(req.user?.id, req.user?.owner_id);
        if (!organizationId) {
            return res.status(404).send(new ServerResponse(false, null, "Organization not found"));
        }

        const actor = await TimeOffController.getActorContext(req.user?.id, req.user?.team_id);
        if (!actor?.actor_team_member_id) {
            return res.status(400).send(new ServerResponse(false, null, "Missing team member context"));
        }

        const scopeParams: any[] = [organizationId, startDate, endDate];
        let scopeFilter = "";
        if (!isTimeOffApprover(req.user, actor.is_admin)) {
            scopeParams.push(actor.actor_team_member_id);
            scopeFilter = ` AND tm.id = $4::UUID`;
        }

        const query = `
            SELECT
                tm.id AS team_member_id,
                u.name AS member_name,
                u.email AS member_email,
                COALESCE(
                    json_agg(
                        json_build_object(
                            'id', mto.id,
                            'start_date', TO_CHAR(mto.start_date, 'YYYY-MM-DD'),
                            'end_date', TO_CHAR(mto.end_date, 'YYYY-MM-DD'),
                            'reason', mto.reason,
                            'is_full_day', mto.is_full_day,
                            'hours_off', mto.hours_off,
                            'timezone', mto.timezone,
                            'type', mto.type
                        )
                    ) FILTER (WHERE mto.id IS NOT NULL),
                    '[]'::json
                ) AS time_off_periods,
                COALESCE(
                    SUM(
                        EXTRACT(DAY FROM (
                            LEAST(mto.end_date, $3::timestamp) -
                            GREATEST(mto.start_date, $2::timestamp)
                        )) + 1
                    ),
                    0
                ) AS total_days_off
            FROM team_members tm
            JOIN users u ON tm.user_id = u.id
            LEFT JOIN member_time_off mto ON tm.id = mto.team_member_id
                AND mto.status = 'approved'
                AND mto.end_date >= $2
                AND mto.start_date <= $3
            WHERE tm.team_id IN (
                SELECT id FROM teams WHERE organization_id = $1
            )
            ${scopeFilter}
            GROUP BY tm.id, u.name, u.email
            ORDER BY u.name
        `;

        const result = await db.query(query, scopeParams);

        return res.status(200).send(new ServerResponse(true, result.rows));
    }
}
