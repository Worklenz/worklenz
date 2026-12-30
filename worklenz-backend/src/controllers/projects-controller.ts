import moment from "moment";
import db from "../config/db";
import HandleExceptions from "../decorators/handle-exceptions";
import {IWorkLenzRequest} from "../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../interfaces/worklenz-response";
import {ServerResponse} from "../models/server-response";
import {LOG_DESCRIPTIONS, LOG_I18N_KEYS} from "../shared/constants";
import {SqlHelper} from "../shared/sql-helpers";
import {getColor} from "../shared/utils";
import {generateProjectKey} from "../utils/generate-project-key";
import WorklenzControllerBase from "./worklenz-controller-base";
import { NotificationsService } from "../services/notifications/notifications.service";
import { IPassportSession } from "../interfaces/passport-session";
import { SocketEvents } from "../socket.io/events";
import { IO } from "../shared/io";
import { notifyProjectDateChanges } from "../shared/project-date-notifications";
import { getCurrentProjectsCount, getFreePlanSettings, getOwnerIdByTeam } from "../shared/paddle-utils";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import { ActivityLoggingService } from "../services/activity-logging.service";
import { NON_GUEST_ACCESS_JOIN, NON_GUEST_ACCESS_PREDICATE } from "../shared/guest-access-sql";
import { canUseFeature } from "../shared/entitlements/gates";
import { getProjectAccessForRequest } from "../shared/project-access";
import { canViewAllTeamProjects } from "../shared/team-permissions";
import { getProjectRolePermissionFlags, getVisibleProjectIds } from "../shared/project-role-permissions";
import { stripProjectFinanceFields } from "../shared/strip-finance-fields";
import { actorFromSessionUser, logAuditEvent } from "../services/audit-log.service";
import { captureProjectSettings, logProjectSettingChanges } from "../services/project-settings-audit.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import {
  emitProjectPermissionChanged,
} from "../shared/pm-lifecycle";


export default class ProjectsController extends WorklenzControllerBase {

  // Legacy logging methods removed - now using ActivityLoggingService

  private static async getAllKeysByTeamId(teamId?: string) {
    if (!teamId) return [];
    try {
      const result = await db.query("SELECT key FROM projects WHERE team_id = $1;", [teamId]);
      return result.rows.map((project: any) => project.key).filter((key: any) => !!key);
    } catch (error) {
      return [];
    }
  }

  private static async notifyProjecManagertUpdates(projectId: string, user: IPassportSession, projectManagerTeamMemberId: string | null) {

    if (projectManagerTeamMemberId) {
      const q = `SELECT (SELECT user_id FROM team_member_info_view WHERE team_member_id = $2) AS user_id,
                        (SELECT socket_id FROM users WHERE id = (SELECT user_id FROM team_member_info_view WHERE team_member_id = $2)) AS socket_id,
                        (SELECT name FROM projects WHERE id = $1) AS project_name
                  FROM project_members pm WHERE project_id = $1
                                          AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')`;

      const result = await db.query(q, [projectId, projectManagerTeamMemberId]);
      const [data] = result.rows;

      if (projectManagerTeamMemberId !== user.team_member_id) {
        void NotificationsService.createNotification({
          userId: data.user_id,
          teamId: user?.team_id as string,
          socketId: data.socket_id,
          message: `You're assigned as the <b> Project Manager </b> of the <b> ${data.project_name} </b>.`,
          taskId: null,
          projectId: projectId as string
        });
      }
    }

    IO.emitToProjectRoom(
      projectId as string,
      SocketEvents.PROJECT_DATA_CHANGE,
      { user_id: user.id },
      { excludeSocketId: user.socket_id || undefined }
    );

  }

  @HandleExceptions({
    raisedExceptions: {
      "PROJECT_EXISTS_ERROR": `A project with the name "{0}" already exists. Please choose a different name.`
    }
  })
  public static async create(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    if (!isSelfHostedDeployment() && req.user?.subscription_status === "free" && req.user?.owner_id) {
      const limits = await getFreePlanSettings();
      const projectsCount = await getCurrentProjectsCount(req.user.owner_id);
      const projectsLimit = parseInt(limits.projects_limit);

      if (parseInt(projectsCount) >= projectsLimit) {
        return res.status(200).send(new ServerResponse(false, [], `Sorry, the free plan cannot have more than ${projectsLimit} projects.`));
      }
    }

    if ((req.body.phase_assignees_enabled === true || req.body.phase_assignees_enabled === "true") && !canUseFeature(req.user, "phase_assignee")) {
      return res.status(403).send(new ServerResponse(false, null, "Phase assignees require a Pro plan"));
    }

    const q = `SELECT create_project($1) AS project`;

    req.body.team_id = req.user?.team_id || null;
    req.body.user_id = req.user?.id || null;

    req.body.folder_id = req.body.folder_id || null;
    req.body.category_id = req.body.category_id?.trim() || null;
    req.body.client_name = req.body.client_name?.trim() || null;
    req.body.project_created_log = LOG_DESCRIPTIONS.PROJECT_CREATED;
    req.body.project_member_added_log = LOG_DESCRIPTIONS.PROJECT_MEMBER_ADDED;
    req.body.project_manager_id = req.body.project_manager ? req.body.project_manager.id : null;
    req.body.priority_id = req.body.priority_id || null;
    req.body.project_type = req.body.project_type === "software" ? "software" : "general";

    if (Object.prototype.hasOwnProperty.call(req.body, "members_can_view_client_team")) {
      if (typeof req.body.members_can_view_client_team !== "boolean") {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              null,
              "members_can_view_client_team must be a boolean."
            )
          );
      }
    }

    // FIX: Format dates consistently like tasks - parse as date-only strings to avoid timezone issues
    if (req.body.start_date) {
      req.body.start_date = req.body.start_date.toString().split('T')[0]; // Ensure YYYY-MM-DD format
    }
    if (req.body.end_date) {
      req.body.end_date = req.body.end_date.toString().split('T')[0]; // Ensure YYYY-MM-DD format
    }

    const keys = await this.getAllKeysByTeamId(req.user?.team_id as string);
    req.body.key = generateProjectKey(req.body.name, keys) || null;

    const result = await db.query(q, [JSON.stringify(req.body)]);
    const [data] = result.rows;

    // Log project creation after successful database operation
    if (data.project?.id) {
      await this.setProjectPriority(data.project.id, req.body.priority_id, req.user?.team_id || null);

      if (data.project.project_type === "software") {
        await this.createDefaultSprint(data.project.id);
      }

      await ActivityLoggingService.logProjectCreated(
        req.user?.team_id || "",
        data.project.id,
        req.user?.id || "",
        req.body.name
      );

      // additive alongside ActivityLoggingService above, which logs
      // into the separate per-task activity_logs table and is out of scope per the spec's
      // non-goals; this call targets audit_events only.
      if (req.user?.organization_id) {
        logAuditEvent({
          organizationId: req.user.organization_id,
          teamId: req.user.team_id || null,
          actor: actorFromSessionUser(req.user),
          eventType: AUDIT_EVENT_TYPE.PROJECT_CREATED.id,
          description: `Created project "${req.body.name}"`,
        });
      }
    }

    return res.status(200).send(new ServerResponse(true, data.project || {}));
  }

  /** New software projects start with a planned "Sprint 1" so the Backlog is ready for planning. */
  private static async createDefaultSprint(projectId: string): Promise<void> {
    const q = `
      INSERT INTO project_phases (name, color_code, project_id, sort_index, sprint_status)
      SELECT $2, $3, $1, 1, 'planned'
      WHERE NOT EXISTS (SELECT 1 FROM project_phases WHERE project_id = $1);
    `;
    await db.query(q, [projectId, this.DEFAULT_SPRINT_NAME, this.DEFAULT_SPRINT_COLOR]);
  }

  private static readonly DEFAULT_SPRINT_NAME = "Sprint 1";
  private static readonly DEFAULT_SPRINT_COLOR = "#fbc84c";

  @HandleExceptions()
  public static async updatePinnedView(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const projectId = req.body.project_id;
    const teamMemberId = req.user?.team_member_id;

    // Build dynamic SET clause — only update fields that are provided
    const updates: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;

    const VALID_GROUP_BY = ['status', 'priority', 'phase', 'assignee'];

    if (req.body.default_view) {
      updates.push(`default_view = $${paramIndex++}`);
      params.push(req.body.default_view);
    }

    if (req.body.task_list_group_by && VALID_GROUP_BY.includes(req.body.task_list_group_by)) {
      updates.push(`task_list_group_by = $${paramIndex++}`);
      params.push(req.body.task_list_group_by);
    }

    if (req.body.board_group_by && VALID_GROUP_BY.includes(req.body.board_group_by)) {
      updates.push(`board_group_by = $${paramIndex++}`);
      params.push(req.body.board_group_by);
    }

    if (updates.length === 0) {
      return res.status(200).send(new ServerResponse(true, null));
    }

    params.push(projectId, teamMemberId);
    const q = `UPDATE project_members SET ${updates.join(', ')} WHERE project_id = $${paramIndex++} AND team_member_id = $${paramIndex}`;
    await db.query(q, params);

    return res.status(200).send(new ServerResponse(true, null));
  }

  @HandleExceptions()
  public static async getMyProjectsToTasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    const q = `SELECT p.id, p.name, p.color_code, p.start_date, p.end_date
               FROM projects p
               ${NON_GUEST_ACCESS_JOIN('$2')}
               -- For non-admins, require explicit project membership
               LEFT JOIN project_members pm ON pm.project_id = p.id 
                 AND pm.team_member_id = (SELECT id FROM team_members WHERE user_id = $2 AND team_id = p.team_id)
               WHERE p.team_id = $1
                 AND p.id = ANY($3::UUID[])
                 AND ${NON_GUEST_ACCESS_PREDICATE}
                 AND (
                   r.owner = TRUE 
                   OR r.admin_role = TRUE
                   OR pm.id IS NOT NULL
                 )
                 AND COALESCE(p.archived_for_team, FALSE) = FALSE
                 AND NOT EXISTS (
                   SELECT 1
                   FROM archived_projects ap
                   WHERE ap.project_id = p.id
                     AND ap.user_id = $2
                 )
               ORDER BY p.name ASC`;
    const result = await db.query(q, [req.user?.team_id, req.user?.id || null, visibleProjectIds]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  private static async setProjectPriority(projectId: string, priorityId: string | null, teamId: string | null) {
    const q = `
      UPDATE projects
      SET priority_id = $2::UUID
      WHERE id = $1
        AND team_id = $3;
    `;
    await db.query(q, [projectId, priorityId, teamId]);
  }

  @HandleExceptions()
  public static async getMyProjects(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    const {searchQuery, searchParams = [], size, offset} = this.toPaginationOptions(req.query, "name", false, 1);
    const userId = req.user?.id;
    
    // Use parameterized queries for user ID
    // Calculate parameter offsets: team_id=$1, then searchParams, then userId references
    const teamIdParam = 1;
    const firstSearchParam = teamIdParam + 1;
    const userIdParam = firstSearchParam + searchParams.length;
    const limitParam = userIdParam + 1;
    const offsetParam = userIdParam + 2;
    
    const isFavorites = req.query.filter === "1" ? ` AND EXISTS(SELECT user_id FROM favorite_projects WHERE user_id = $${userIdParam} AND project_id = projects.id)` : "";
    
    const isArchived = req.query.filter === "2"
      ? ` AND (COALESCE(projects.archived_for_team, FALSE) = TRUE OR EXISTS(SELECT user_id FROM archived_projects WHERE user_id = $${userIdParam} AND project_id = projects.id))`
      : ` AND COALESCE(projects.archived_for_team, FALSE) = FALSE AND NOT EXISTS(SELECT user_id FROM archived_projects WHERE user_id = $${userIdParam} AND project_id = projects.id)`;
    const q = `
      SELECT ROW_TO_JSON(rec) AS projects
      FROM (SELECT COUNT(*) AS total,
                   (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                    FROM (SELECT id,
                                 name,
                                 EXISTS(SELECT user_id
                                        FROM favorite_projects
                                        WHERE user_id = '${req.user?.id}'
                                          AND project_id = projects.id) AS favorite,
                                 EXISTS(SELECT user_id
                                        FROM archived_projects
                                        WHERE user_id = '${req.user?.id}'
                                          AND project_id = projects.id) AS archived,
                                 color_code,
                                 to_jsonb(projects)->>'worklenz_id' AS worklenz_id,
                                 (SELECT COUNT(*)
                                  FROM tasks
                                  WHERE archived IS FALSE
                                    AND project_id = projects.id) AS all_tasks_count,
                                 (SELECT COUNT(*)
                                  FROM tasks
                                  WHERE archived IS FALSE
                                    AND project_id = projects.id
                                    AND status_id IN (SELECT id
                                                      FROM task_statuses
                                                      WHERE project_id = projects.id
                                                        AND category_id IN
                                                            (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE))) AS completed_tasks_count,
                                 (SELECT COUNT(*)
                                  FROM project_members
                                  WHERE project_id = projects.id) AS members_count,
                                 (SELECT get_project_members(projects.id)) AS names,
                                 (SELECT CASE
                                           WHEN ((SELECT MAX(updated_at)
                                                  FROM tasks
                                                  WHERE archived IS FALSE
                                                    AND project_id = projects.id) >
                                                 updated_at)
                                             THEN (SELECT MAX(updated_at)
                                                   FROM tasks
                                                   WHERE archived IS FALSE
                                                     AND project_id = projects.id)
                                           ELSE updated_at END) AS updated_at
                          FROM projects
                          WHERE team_id = $${teamIdParam} AND projects.id = ANY($${offsetParam + 1}::UUID[]) ${isArchived} ${isFavorites} ${searchQuery}
                            AND is_member_of_project(projects.id
                              , $${userIdParam}
                              , $${teamIdParam})
                          ORDER BY updated_at DESC
                          LIMIT $${limitParam} OFFSET $${offsetParam}) t) AS data
            FROM projects
            WHERE team_id = $${teamIdParam} AND projects.id = ANY($${offsetParam + 1}::UUID[]) ${isArchived} ${isFavorites} ${searchQuery}
              AND is_member_of_project(projects.id
                , $${userIdParam}
                , $${teamIdParam})) rec;
    `;
    const result = await db.query(q, [req.user?.team_id || null, ...searchParams, userId, size, offset, visibleProjectIds]);
    const [data] = result.rows;
    const projects = Array.isArray(data?.projects.data) ? data?.projects.data : [];
    for (const project of projects) {
      project.progress = project.all_tasks_count > 0
        ? ((project.completed_tasks_count / project.all_tasks_count) * 100).toFixed(0) : 0;

    }
    return res.status(200).send(new ServerResponse(true, data?.projects || this.paginatedDatasetDefaultStruct));
  }

  private static readonly NONE_FILTER_SENTINEL = "none";

  private static getFilterByCategoryWhereClosure(text: string, paramOffset: number): { clause: string; params: string[] } {
    if (!text) return { clause: "", params: [] };
    const ids = text.split(" ").filter(id => id.trim());
    const includesNone = ids.includes(ProjectsController.NONE_FILTER_SENTINEL);
    const realIds = ids.filter(id => id !== ProjectsController.NONE_FILTER_SENTINEL);

    if (includesNone && realIds.length === 0) {
      return { clause: "AND category_id IS NULL", params: [] };
    }
    if (includesNone && realIds.length > 0) {
      const { clause } = SqlHelper.buildInClause(realIds, paramOffset);
      return { clause: `AND (category_id IS NULL OR category_id IN (${clause}))`, params: realIds };
    }
    const { clause } = SqlHelper.buildInClause(realIds, paramOffset);
    return { clause: `AND category_id IN (${clause})`, params: realIds };
  }

  private static getFilterByStatusWhereClosure(text: string, paramOffset: number): { clause: string; params: string[] } {
    if (!text) return { clause: "", params: [] };
    const statusIds = text.split(" ").filter(id => id.trim());
    const { clause } = SqlHelper.buildInClause(statusIds, paramOffset);
    return { clause: `AND status_id IN (${clause})`, params: statusIds };
  }

  private static getFilterByPriorityWhereClosure(text: string, paramOffset: number): { clause: string; params: string[] } {
    if (!text) return { clause: "", params: [] };
    const ids = text.split(" ").filter(id => id.trim());
    const includesNone = ids.includes(ProjectsController.NONE_FILTER_SENTINEL);
    const realIds = ids.filter(id => id !== ProjectsController.NONE_FILTER_SENTINEL);

    if (includesNone && realIds.length === 0) {
      return { clause: "AND priority_id IS NULL", params: [] };
    }
    if (includesNone && realIds.length > 0) {
      const { clause } = SqlHelper.buildInClause(realIds, paramOffset);
      return { clause: `AND (priority_id IS NULL OR priority_id IN (${clause}))`, params: realIds };
    }
    const { clause } = SqlHelper.buildInClause(realIds, paramOffset);
    return { clause: `AND priority_id IN (${clause})`, params: realIds };
  }


  private static getFilterByClientWhereClosure(
    text: string,
    paramOffset: number
  ): { clause: string; innerClause: string; params: string[] } {
    if (!text) return { clause: "", innerClause: "", params: [] };

    const ids = text.split(" ").filter(id => id.trim());
    const includesNone = ids.includes(ProjectsController.NONE_FILTER_SENTINEL);
    const realIds = ids.filter(id => id !== ProjectsController.NONE_FILTER_SENTINEL);

    const buildClauses = (alias: string, inClause: string): string => {
      if (includesNone && realIds.length === 0) {
        return `AND ${alias}.client_id IS NULL`;
      }
      if (includesNone && realIds.length > 0) {
        return `AND (${alias}.client_id IS NULL OR ${alias}.client_id IN (${inClause}))`;
      }
      return `AND ${alias}.client_id IN (${inClause})`;
    };

    // The IN clause is param-offset-based and identical for both aliases;
    // only the table qualifier differs.
    const { clause: inClause } = realIds.length > 0
      ? SqlHelper.buildInClause(realIds, paramOffset)
      : { clause: "" };

    return {
      clause:      buildClauses("projects", inClause),
      innerClause: buildClauses("p2",       inClause),
      params:      realIds,
    };
  }

  private static getFilterByProjectTypeWhereClosure(
    text: string,
    paramOffset: number
  ): { clause: string; params: string[] } {
    if (typeof text !== "string" || !text) return { clause: "", params: [] };
    const types = text
      .split(" ")
      .map(type => type.trim())
      .filter(type => type === "software" || type === "general");
    if (types.length === 0) return { clause: "", params: [] };
    const { clause } = SqlHelper.buildInClause(types, paramOffset);
    return {
      clause: `AND COALESCE(project_type, 'general') IN (${clause})`,
      params: types,
    };
  }

  /**
   * Validates and maps sort field
   * Maps frontend field names to safe database column names
   */
  private static validateAndMapSortField(field: string | string[] | undefined, defaultField: string = "name"): string {
    // If field is an array, use the first element or default
    const sortField = Array.isArray(field) ? field[0] : (field || defaultField);
    
    // Whitelist of allowed sort fields for projects
    // Maps frontend field names to safe database column names
    const fieldMapping: Record<string, string> = {
      'name': 'name',
      'NAME': 'name',
      'updated_at': 'updated_at',
      'UPDATED_AT': 'updated_at',
      'created_at': 'created_at',
      'start_date': 'start_date',
      'end_date': 'end_date',
      'END_DATE': 'end_date',
      'project_type': 'project_type',
      'PROJECT_TYPE': 'project_type',
      // Sort by the status's configured display order, not its id — status_id
      // is a UUID, so ordering by the raw column would sort rows in an
      // effectively random order that happens to be stable between requests.
      'status': `(SELECT sort_order FROM sys_project_statuses WHERE id = projects.status_id)`,
      'STATUS': `(SELECT sort_order FROM sys_project_statuses WHERE id = projects.status_id)`,
      'status_id': `(SELECT sort_order FROM sys_project_statuses WHERE id = projects.status_id)`,
      // For category sorting, use natural sort by extracting and padding numbers
      // This ensures "Category 2" comes before "Category 10"
      'category': `(
        SELECT 
          REGEXP_REPLACE(
            REGEXP_REPLACE(name, '([0-9]+)', LPAD('\\1', 20, '0'), 'g'),
            '\\s+', ' ', 'g'
          )
        FROM project_categories 
        WHERE id = projects.category_id
      )`,
      'category_id': `(
        SELECT
          REGEXP_REPLACE(
            REGEXP_REPLACE(name, '([0-9]+)', LPAD('\\1', 20, '0'), 'g'),
            '\\s+', ' ', 'g'
          )
        FROM project_categories
        WHERE id = projects.category_id
      )`,
      'CATEGORY': `(
        SELECT
          REGEXP_REPLACE(
            REGEXP_REPLACE(name, '([0-9]+)', LPAD('\\1', 20, '0'), 'g'),
            '\\s+', ' ', 'g'
          )
        FROM project_categories
        WHERE id = projects.category_id
      )`, // Map CATEGORY column key from frontend
      'client_name': `(SELECT name FROM clients WHERE id = projects.client_id)`, // fix bug 751
      'CLIENT': `(SELECT name FROM clients WHERE id = projects.client_id)`, // Map CLIENT column key from frontend
      'priority': `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`,
      'PRIORITY': `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`,
      'priority_id': `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`,
      'PRIORITY_ID': `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`,
      'priority_name': `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`,
      'PRIORITY_NAME': `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`,
      'project_owner': 'owner_id',
      'PROJECT_OWNER': 'owner_id',
      'WORKLENZ_ID': "to_jsonb(projects)->>'worklenz_id'",
      'worklenz_id': "to_jsonb(projects)->>'worklenz_id'",
    };

    // If the field is already a valid database column name (contains dot or matches exactly)
    if (typeof sortField === 'string') {
      // Check if it's already a qualified column name (e.g., "projects.name")
      if (sortField.includes('.') || sortField === 'updated_at') {
        // Validate it's a safe column name (alphanumeric, underscore, dot only)
        // Remove any invalid characters
        const sanitized = sortField.replace(/[^a-zA-Z0-9_.]/g, '');
        if (/^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(sanitized)) {
          return sanitized;
        }
      }
      
      // Map frontend field name to database column
      if (fieldMapping[sortField]) {
        return fieldMapping[sortField];
      }
    }

    // Default to safe field if invalid
    return fieldMapping[defaultField] || 'name';
  }

  /**
   * Validates and maps sort field for project members
   */
  private static validateAndMapMemberSortField(field: string | string[] | undefined, defaultField: string = "name"): string {
    const sortField = Array.isArray(field) ? field[0] : (field || defaultField);
    
    // Whitelist of allowed sort fields for project members
    const fieldMapping: Record<string, string> = {
      'name': 'name',
      'email': 'email',
      'access': 'role_level',
      'role_level': 'role_level',
      'job_title': 'job_title',
      'all_tasks_count': 'all_tasks_count',
      'completed_tasks_count': 'completed_tasks_count',
    };

    if (typeof sortField === 'string') {
      // Validate it's a safe column name
      const sanitized = sortField.replace(/[^a-zA-Z0-9_]/g, '');
      if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(sanitized)) {
        // Check if it's in the whitelist
        if (fieldMapping[sanitized]) {
          return fieldMapping[sanitized];
        }
      }
    }

    return fieldMapping[defaultField] || 'name';
  }

  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    // userId is pushed once, unconditionally, as $2 — every clause below that
    // needs it (member check, favorites, archived, and the per-row EXISTS
    // checks in the SELECT list) references that same parameter instead of
    // each pushing its own copy or, worse, interpolating the value into the
    // SQL text directly.
    const userId = req.user?.id;
    const queryParams: any[] = [req.user?.team_id || null, userId];
    let paramOffset = 3;

    let filterByMember = "";
    let isFavorites = "";
    let isArchived = "";

    if (!canViewAllTeamProjects(req.user)) {
      filterByMember = ` AND is_member_of_project(projects.id, $2, $1) `;
    }

    if (req.query.filter === "1") {
      isFavorites = ` AND EXISTS(SELECT user_id FROM favorite_projects WHERE user_id = $2 AND project_id = projects.id)`;
    }

    if (req.query.filter === "2") {
      isArchived = ` AND (COALESCE(projects.archived_for_team, FALSE) = TRUE OR EXISTS(SELECT user_id FROM archived_projects WHERE user_id = $2 AND project_id = projects.id))`;
    } else {
      isArchived = ` AND COALESCE(projects.archived_for_team, FALSE) = FALSE AND NOT EXISTS(SELECT user_id FROM archived_projects WHERE user_id = $2 AND project_id = projects.id)`;
    }

    const categoriesResult = this.getFilterByCategoryWhereClosure(req.query.categories as string, paramOffset);
    if (categoriesResult.params.length > 0) {
      queryParams.push(...categoriesResult.params);
      paramOffset += categoriesResult.params.length;
    }

    const statusesResult = this.getFilterByStatusWhereClosure(req.query.statuses as string, paramOffset);
    if (statusesResult.params.length > 0) {
      queryParams.push(...statusesResult.params);
      paramOffset += statusesResult.params.length;
    }

    const prioritiesResult = this.getFilterByPriorityWhereClosure(req.query.priorities as string, paramOffset);
    if (prioritiesResult.params.length > 0) {
      queryParams.push(...prioritiesResult.params);
      paramOffset += prioritiesResult.params.length;
    }

    const clientsResult = this.getFilterByClientWhereClosure(req.query.clients as string, paramOffset);
    if (clientsResult.params.length > 0) {
      queryParams.push(...clientsResult.params);
      paramOffset += clientsResult.params.length;
    }

    const projectTypesResult = this.getFilterByProjectTypeWhereClosure(
      req.query.project_types as string,
      paramOffset
    );
    if (projectTypesResult.params.length > 0) {
      queryParams.push(...projectTypesResult.params);
      paramOffset += projectTypesResult.params.length;
    }

    // Now get search query with correct paramOffset
    const {searchQuery, searchParams, sortField, sortOrder, size, offset} = this.toPaginationOptions(req.query, "name", false, paramOffset);
    
    // Add search parameters to queryParams
    if (searchParams.length > 0) {
      queryParams.push(...searchParams);
      paramOffset += searchParams.length;
    }

    // Validate and sanitize sort field
    const safeSortField = this.validateAndMapSortField(sortField, "name");
    const safeSortOrder = (sortOrder === "desc" || sortOrder === "DESC" || sortOrder === "descend") ? "DESC" : "ASC";

    // Special handling for CLIENT and CATEGORY sorts: put NULLs/empty values last
    // and sort non-empty values normally
    let orderByClause = `${safeSortField} ${safeSortOrder} NULLS LAST`;
    if ((sortField === 'CLIENT' || sortField === 'client_name') && safeSortField.includes('SELECT name FROM clients')) {
      orderByClause = `(${safeSortField} IS NOT NULL) DESC, ${safeSortField} ${safeSortOrder} NULLS LAST`;
    } else if ((sortField === 'CATEGORY' || sortField === 'category' || sortField === 'category_id') && safeSortField.includes('REGEXP_REPLACE')) {
      orderByClause = `(${safeSortField} IS NOT NULL) DESC, ${safeSortField} ${safeSortOrder} NULLS LAST`;
    }

    const categories = categoriesResult.clause;
    const statuses = statusesResult.clause;
    const priorities = prioritiesResult.clause;
    const clients = clientsResult.clause;
    const projectTypes = projectTypesResult.clause;

    const q = `
      SELECT ROW_TO_JSON(rec) AS projects
      FROM (SELECT COUNT(*) AS total,
                   (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                    FROM (SELECT id,
                                 name,
                                 (SELECT name FROM sys_project_statuses WHERE id = status_id) AS status,
                                 (SELECT color_code FROM sys_project_statuses WHERE id = status_id) AS status_color,
                                 (SELECT icon FROM sys_project_statuses WHERE id = status_id) AS status_icon,
                                 EXISTS(SELECT user_id
                                        FROM favorite_projects
                                        WHERE user_id = $2
                                          AND project_id = projects.id) AS favorite,
                                 EXISTS(SELECT user_id
                                        FROM archived_projects
                                        WHERE user_id = $2
                                          AND project_id = projects.id) AS archived,
                                 color_code,
                                 start_date,
                                 end_date,
                                 project_type,
                                 category_id,
                                 to_jsonb(projects)->>'worklenz_id' AS worklenz_id,
                                 (SELECT COUNT(*)
                                  FROM tasks
                                  WHERE archived IS FALSE
                                    AND project_id = projects.id) AS all_tasks_count,
                                 (SELECT COUNT(*)
                                  FROM tasks
                                  WHERE archived IS FALSE
                                    AND project_id = projects.id
                                    AND status_id IN (SELECT id
                                                      FROM task_statuses
                                                      WHERE project_id = projects.id
                                                        AND category_id IN
                                                            (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE))) AS completed_tasks_count,
                                 (SELECT COUNT(*)
                                  FROM project_members
                                  WHERE project_id = projects.id) AS members_count,
                                 (SELECT get_project_members(projects.id)) AS names,
                                 (SELECT name FROM clients WHERE id = projects.client_id) AS client_name,
                                 (SELECT name FROM users WHERE id = projects.owner_id) AS project_owner,
                                 (SELECT name FROM project_categories WHERE id = projects.category_id) AS category_name,
                                 (SELECT color_code
                                  FROM project_categories
                                  WHERE id = projects.category_id) AS category_color,
                                 projects.priority_id,
                                 (SELECT name FROM sys_project_priorities WHERE id = projects.priority_id) AS priority_name,
                                 (SELECT color_code FROM sys_project_priorities WHERE id = projects.priority_id) AS priority_color,
                                 (SELECT color_code_dark FROM sys_project_priorities WHERE id = projects.priority_id) AS priority_color_dark,

                                  ((SELECT team_member_id as team_member_id
                                    FROM project_members
                                    WHERE project_id = projects.id
                                      AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')
                                    ORDER BY created_at
                                    LIMIT 1)) AS project_manager_team_member_id,

                                  (SELECT default_view
                                    FROM project_members prm
                                    WHERE prm.project_id = projects.id
                                      AND team_member_id = '${req.user?.team_member_id}') AS team_member_default_view,

                                  EXISTS(
                                    SELECT 1
                                    FROM project_members pm
                                    WHERE pm.project_id = projects.id
                                      AND pm.team_member_id = '${req.user?.team_member_id}'
                                      AND pm.project_access_level_id = (
                                        SELECT id FROM project_access_levels WHERE key = 'GUEST'
                                      )
                                  ) AS is_guest,

                                 (SELECT CASE
                                           WHEN ((SELECT MAX(updated_at)
                                                  FROM tasks
                                                  WHERE archived IS FALSE
                                                    AND project_id = projects.id) >
                                                 updated_at)
                                             THEN (SELECT MAX(updated_at)
                                                   FROM tasks
                                                   WHERE archived IS FALSE
                                                     AND project_id = projects.id)
                                           ELSE updated_at END) AS updated_at
                          FROM projects
                          WHERE team_id = $1 AND projects.id = ANY($${paramOffset + 2}::UUID[]) ${categories} ${statuses} ${priorities} ${clients} ${projectTypes} ${isArchived} ${isFavorites} ${filterByMember} ${searchQuery}
                          ORDER BY ${orderByClause}
                          LIMIT $${paramOffset} OFFSET $${paramOffset + 1}) t) AS data
            FROM projects
            WHERE team_id = $1 AND projects.id = ANY($${paramOffset + 2}::UUID[]) ${categories} ${statuses} ${priorities} ${clients} ${projectTypes} ${isArchived} ${isFavorites} ${filterByMember} ${searchQuery}) rec;
    `;
    
    // Add pagination parameters at the end
    queryParams.push(size, offset);
    queryParams.push(visibleProjectIds);
    
    
    const result = await db.query(q, queryParams);
    const [data] = result.rows;

    for (const project of data?.projects.data || []) {
      project.progress = project.all_tasks_count > 0
        ? ((project.completed_tasks_count / project.all_tasks_count) * 100).toFixed(0) : 0;

      project.updated_at_string = moment(project.updated_at).fromNow();

      project.names = this.createTagList(project?.names);
      project.names.map((a: any) => a.color_code = getColor(a.name));

     if (project.project_manager_team_member_id) {
        project.project_manager = {
          id : project.project_manager_team_member_id
        };
     }

    }

    return res.status(200).send(new ServerResponse(true, data?.projects || this.paginatedDatasetDefaultStruct));
  }

  @HandleExceptions()
  public static async getMembersByProjectId(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {sortField, sortOrder, size, offset} = this.toPaginationOptions(req.query, "name");
    
    // Validate and sanitize sort field
    const safeSortField = this.validateAndMapMemberSortField(sortField, "name");
    const safeSortOrder = (sortOrder === "desc" || sortOrder === "DESC") ? "DESC" : "ASC";
    
    const search = (req.query.search || "").toString().trim();
    // `team` = non-guests, `guest` = guests only, anything else = all (backward compatible).
    const memberType = (req.query.member_type || "").toString().trim().toLowerCase();

    let searchFilter = "";
    const params = [req.params.id, req.user?.team_id ?? null, size, offset];
    if (search) {
      searchFilter = `
        AND (
          (SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id) ILIKE '%' || $5 || '%'
          OR (SELECT email FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id) ILIKE '%' || $5 || '%'
        )
      `;
      params.push(search);
    }

    const isGuestPredicate = `(pal.key = 'GUEST' OR COALESCE(tm.is_guest, FALSE) = TRUE)`;
    let memberTypeFilter = "";
    if (memberType === "guest") {
      memberTypeFilter = `AND ${isGuestPredicate}`;
    } else if (memberType === "team") {
      memberTypeFilter = `AND NOT ${isGuestPredicate}`;
    }

    const q = `
      WITH filtered_members AS (
        SELECT project_members.id,
               team_member_id,
               (SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id) AS name,
               (SELECT email FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id) AS email,
               u.avatar_url,
               (SELECT COUNT(*) FROM tasks WHERE archived IS FALSE AND project_id = project_members.project_id AND id IN (SELECT task_id FROM tasks_assignees WHERE tasks_assignees.project_member_id = project_members.id)) AS all_tasks_count,
               (SELECT COUNT(*) FROM tasks WHERE archived IS FALSE AND project_id = project_members.project_id AND id IN (SELECT task_id FROM tasks_assignees WHERE tasks_assignees.project_member_id = project_members.id) AND status_id IN (SELECT id FROM task_statuses WHERE category_id = (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE))) AS completed_tasks_count,
               EXISTS(SELECT email FROM email_invitations WHERE team_member_id = project_members.team_member_id AND email_invitations.team_id = $2) AS pending_invitation,
                COALESCE(pal.name, (SELECT name FROM roles WHERE id = tm.role_id), 'Member') AS access,
                COALESCE(pal.name, (SELECT name FROM roles WHERE id = tm.role_id), 'Member') AS access_level,
               (SELECT name FROM job_titles WHERE id = tm.job_title_id) AS job_title,
                 CASE
                   WHEN (SELECT name FROM roles WHERE id = tm.role_id) = 'Team Lead' THEN 3
                   WHEN (SELECT owner FROM roles WHERE id = tm.role_id) = true THEN 1
                   WHEN (SELECT admin_role FROM roles WHERE id = tm.role_id) = true THEN 2
                   WHEN pal.key = 'GUEST' THEN 5
                   ELSE 4
                 END AS role_level
         FROM project_members
         INNER JOIN team_members tm ON project_members.team_member_id = tm.id
         LEFT JOIN users u ON tm.user_id = u.id
         LEFT JOIN project_access_levels pal ON project_members.project_access_level_id = pal.id
         WHERE project_id = $1
         ${memberTypeFilter}
         ${search ? searchFilter : ""}
      )
      SELECT
        (SELECT COUNT(*) FROM filtered_members) AS total,
        (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
           FROM (
             SELECT * FROM filtered_members
             ORDER BY ${safeSortField} ${safeSortOrder}${safeSortField === 'role_level' ? ", name ASC" : ""}
             LIMIT $3 OFFSET $4) t) AS data
    `;

    const result = await db.query(q, params);
    const [data] = result.rows;

    for (const member of data?.data || []) {
      member.progress = member.all_tasks_count > 0
        ? ((member.completed_tasks_count / member.all_tasks_count) * 100).toFixed(0) : 0;
    }

    return res.status(200).send(new ServerResponse(true, data || this.paginatedDatasetDefaultStruct));
  }

  @HandleExceptions()
  public static async getById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT projects.id,
             projects.name,
             projects.color_code,
             projects.notes,
             projects.key,
             projects.start_date,
             projects.end_date,
             projects.status_id,
             projects.health_id,
             projects.priority_id,
             tp.name AS priority_name,
             tp.color_code AS priority_color,
             tp.color_code_dark AS priority_color_dark,
             projects.created_at,
             projects.updated_at,
             projects.folder_id,
             projects.phase_label,
             projects.project_type,
             projects.auto_archive_on_sprint_complete,
             projects.auto_start_complete_sprints,
             projects.story_point_scale,
             projects.category_id,
             projects.currency,
             projects.budget,
             (projects.estimated_man_days) AS man_days,
             (projects.estimated_working_days) AS working_days,
             (projects.hours_per_day) AS hours_per_day,
             (SELECT name FROM project_categories WHERE id = projects.category_id) AS category_name,
             (SELECT color_code
              FROM project_categories
              WHERE id = projects.category_id) AS category_color,
             (EXISTS(SELECT 1 FROM project_subscribers WHERE project_id = $1 AND user_id = $3)) AS subscribed,
             (SELECT name FROM users WHERE id = projects.owner_id) AS project_owner,
             sps.name AS status,
             sps.color_code AS status_color,
             sps.icon AS status_icon,
             projects.client_id,
             (SELECT name FROM clients WHERE id = projects.client_id) AS client_name,
             projects.use_manual_progress,
             projects.use_weighted_progress,
             projects.use_time_progress,
             projects.auto_assign_task_creator,
             projects.restrict_task_creation,
             projects.phase_assignees_enabled,
             projects.members_can_view_client_team,
             to_jsonb(projects)->>'worklenz_id' AS worklenz_id,
             projects.restrict_tasks_to_assignee,
             projects.auto_assign_subtask_phase,
             (SELECT task_list_group_by FROM project_members WHERE project_id = $1 AND team_member_id = (SELECT id FROM team_members WHERE user_id = $3 AND team_id = $2 LIMIT 1)) AS task_list_group_by,
             (SELECT board_group_by FROM project_members WHERE project_id = $1 AND team_member_id = (SELECT id FROM team_members WHERE user_id = $3 AND team_id = $2 LIMIT 1)) AS board_group_by,
             projects.status_category_order,

             (SELECT COALESCE(ROW_TO_JSON(pm), NULL)
                    FROM (SELECT team_member_id AS id,
                                (SELECT ROW_TO_JSON(pmi)
                                  FROM (SELECT name,
                                              email,
                                              avatar_url
                                        FROM team_member_info_view tmiv
                                        WHERE tmiv.team_member_id = pm.team_member_id
                                          AND tmiv.team_id = (SELECT team_id FROM projects WHERE id = $1)
                                        LIMIT 1) pmi) AS project_manager_info,
                                EXISTS(SELECT email
                                        FROM email_invitations
                                        WHERE team_member_id = pm.team_member_id
                                          AND email_invitations.team_id = (SELECT team_id
                                                                          FROM team_member_info_view
                                                                          WHERE team_member_id = pm.team_member_id
                                                                          LIMIT 1)) AS pending_invitation,
                                (SELECT active FROM team_members WHERE id = pm.team_member_id),
                                COALESCE(pm.finance_access, FALSE) AS finance_access
                          FROM project_members pm
                          WHERE project_id = $1
                            AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')
                          LIMIT 1) pm) AS project_manager
      FROM projects
             LEFT JOIN sys_project_statuses sps ON projects.status_id = sps.id
             LEFT JOIN sys_project_priorities tp ON projects.priority_id = tp.id
      WHERE projects.id = $1
        AND team_id = $2;
    `;
    const result = await db.query(q, [req.params.id, req.user?.team_id ?? null, req.user?.id ?? null]);
    const [data] = result.rows;

    if (data?.project_manager?.id) {
      const info = data.project_manager.project_manager_info;
      if (info && typeof info === "object") {
        data.project_manager.name = info.name;
        data.project_manager.email = info.email;
        data.project_manager.avatar_url = info.avatar_url;
      }
      data.project_manager.color_code = getColor(data.project_manager.name);
    } else if (data) {
      data.project_manager = null;
    }

    // FIX: Format dates consistently like tasks to avoid timezone issues
    if (data) {
      if (data.start_date) {
        data.start_date = moment(data.start_date).format('YYYY-MM-DD');
      }
      if (data.end_date) {
        data.end_date = moment(data.end_date).format('YYYY-MM-DD');
      }

      // Add is_guest flag to indicate if current user is a guest
      const isGuestQuery = `
        SELECT 1
        FROM team_members tm
        WHERE tm.team_id = (SELECT team_id FROM projects WHERE id = $1)
          AND tm.user_id = $2 
          AND tm.is_guest = TRUE
          AND EXISTS (
            SELECT 1
            FROM project_members pm
            WHERE pm.project_id = $1
              AND pm.team_member_id = tm.id
          )
        LIMIT 1;
      `;

      try {
        const isGuestResult = await db.query(isGuestQuery, [req.params.id, req.user?.id]);
        data.is_guest = isGuestResult.rowCount && isGuestResult.rowCount > 0 ? true : false;
      } catch (error) {
        // If query fails, default to false
        data.is_guest = false;
      }

      // Phase 1: current-user permissions for this project (UI must key by project id).
      try {
        const access = await getProjectAccessForRequest(req, req.params.id);
        data.permissions = access.permissions;
        data.task_role_permissions = await getProjectRolePermissionFlags(req.user?.id, req.params.id);
        data.is_project_manager = access.isProjectManager;
        data.finance_access = access.financeAccess;
        data.can_create_projects_from_templates =
          access.canCreateProjectsFromTemplates;

        // Phase 4: omit financial fields when the caller has no finance access.
        if (!access.permissions.finance) {
          const stripped = stripProjectFinanceFields(
            data as Record<string, unknown>,
            false
          );
          if (stripped) {
            Object.assign(data, stripped);
          }
        }
      } catch (error) {
        data.permissions = null;
        data.task_role_permissions = { create_tasks: false, edit_tasks: false, delete_tasks: false, comment: false };
        data.is_project_manager = false;
        data.finance_access = false;
        data.can_create_projects_from_templates = false;
        const stripped = stripProjectFinanceFields(
          data as Record<string, unknown>,
          false
        );
        if (stripped) {
          Object.assign(data, stripped);
        }
      }

      // T1.6: Include resolved category order (never return raw null — always return effective array)
      try {
        const { resolveProjectCategoryOrder } = await import('../shared/status-category-order');
        data.status_category_order = await resolveProjectCategoryOrder(req.params.id);
      } catch (_err) {
        // If resolution fails, leave raw value in place; do not crash the response.
      }
    }

    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions({
    raisedExceptions: {
      "PROJECT_EXISTS_ERROR": `Project with "{0}" name already exists. Please choose a different project name.`
    }
  })
  public static async update(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    if (Object.prototype.hasOwnProperty.call(req.body, "phase_assignees_enabled")) {
      const value = req.body.phase_assignees_enabled;
      if (value !== true && value !== false && value !== "true" && value !== "false") {
        return res.status(400).send(new ServerResponse(false, null, "phase_assignees_enabled must be a boolean"));
      }
      req.body.phase_assignees_enabled = value === true || value === "true";
    }
    if ((req.body.phase_assignees_enabled === true || req.body.phase_assignees_enabled === "true") && !canUseFeature(req.user, "phase_assignee")) {
      const existing = await db.query(
        `SELECT phase_assignees_enabled FROM projects WHERE id = $1 AND team_id = $2`,
        [req.params.id, req.user?.team_id]
      );
      if (!existing.rows[0]?.phase_assignees_enabled) {
        return res.status(403).send(new ServerResponse(false, null, "Phase assignees require a Pro plan"));
      }
    }
    const q = `SELECT update_project($1) AS project;`;

    const key = req.body.key?.toString().trim().toUpperCase();

    if (!key)
      return res.status(200).send(new ServerResponse(false, null, "The project key cannot be empty."));

    if (key.length > 5)
      return res.status(200).send(new ServerResponse(false, null, "The project key length cannot exceed 5 characters."));

    if (req.body.notes && req.body.notes.length > 500) {
      req.body.notes = req.body.notes.substring(0, 500);
    }

    req.body.id = req.params.id;
    req.body.team_id = req.user?.team_id || null;
    req.body.user_id = req.user?.id || null;
    req.body.folder_id = req.body.folder_id || null;
    req.body.category_id = req.body.category_id || null;
    req.body.client_name = req.body.client_name?.trim() || null;
    req.body.project_created_log = LOG_DESCRIPTIONS.PROJECT_UPDATED;
    req.body.project_member_added_log = LOG_DESCRIPTIONS.PROJECT_MEMBER_ADDED;
    req.body.project_member_removed_log = LOG_DESCRIPTIONS.PROJECT_MEMBER_REMOVED;
    req.body.priority_id = req.body.priority_id || null;

    // Phase 2: derive actions from project-scoped permissions (not team role alone).
    const projectAccess = await getProjectAccessForRequest(req, req.params.id);
    const canUpdateProjectPrivacy = projectAccess.permissions.settings;
    const canAssignPm = projectAccess.permissions.assignPm;
    const canMoveProject = projectAccess.permissions.move;

    // PM / Team Lead with settings may toggle restrict_tasks_to_assignee (Phase 0).
    const hasRestrictTasksToAssignee = Object.prototype.hasOwnProperty.call(
      req.body,
      "restrict_tasks_to_assignee"
    );
    if (hasRestrictTasksToAssignee && !canUpdateProjectPrivacy) {
      delete req.body.restrict_tasks_to_assignee;
    }

    // Written only by update_project(); reject non-booleans so string "false" is not coerced.
    const hasMembersCanViewClientTeam = Object.prototype.hasOwnProperty.call(
      req.body,
      "members_can_view_client_team"
    );
    if (hasMembersCanViewClientTeam) {
      if (!canUpdateProjectPrivacy) {
        delete req.body.members_can_view_client_team;
      } else if (typeof req.body.members_can_view_client_team !== "boolean") {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              null,
              "members_can_view_client_team must be a boolean."
            )
          );
      }
    }

    // read before update_project(), which also writes this column,
    // so the audit entry below records the real old → new transition.
    let previousRestrictTasksToAssignee = false;
    if (canUpdateProjectPrivacy && hasRestrictTasksToAssignee) {
      const previousPrivacyResult = await db.query(
        `SELECT restrict_tasks_to_assignee FROM projects WHERE id = $1::UUID AND team_id = $2::UUID LIMIT 1`,
        [req.params.id, req.user?.team_id || null]
      );
      previousRestrictTasksToAssignee = Boolean(previousPrivacyResult.rows[0]?.restrict_tasks_to_assignee);
    }

    const settingsBefore = await captureProjectSettings(req.user, req.params.id);

    // Only Owner/Admin (assignPm) may change the project manager.
    // update_project demotes all PMs then re-applies team_member_id — preserve current PM.
    let previousPmId: string | null = null;
    let previousFinanceAccess: boolean | null = null;
    if (canAssignPm) {
      const previousManagers = await db.query(
        `
          SELECT team_member_id, COALESCE(finance_access, FALSE) AS finance_access
          FROM project_members
          WHERE project_id = $1::UUID
            AND project_access_level_id = (
              SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER'
            )
          ORDER BY created_at ASC
          LIMIT 1;
        `,
        [req.params.id]
      );
      previousPmId = previousManagers.rows[0]?.team_member_id || null;
      previousFinanceAccess =
        previousManagers.rows[0] != null
          ? Boolean(previousManagers.rows[0].finance_access)
          : null;
    }

    if (!canAssignPm) {
      delete req.body.project_manager;
      const managers = await ProjectsController.getProjectManager(req.params.id);
      req.body.team_member_id = managers[0]?.team_member_id || null;
    } else {
      req.body.team_member_id = req.body.project_manager
        ? req.body.project_manager.id
        : null;
    }

    // Move between folders stays Owner/Admin — preserve current folder when denied.
    if (!canMoveProject) {
      const folderResult = await db.query(
        `SELECT folder_id FROM projects WHERE id = $1::UUID AND team_id = $2::UUID LIMIT 1`,
        [req.params.id, req.user?.team_id || null]
      );
      req.body.folder_id = folderResult.rows[0]?.folder_id ?? null;
    } else {
      req.body.folder_id = req.body.folder_id || null;
    }

    // FIX: Format dates consistently like tasks - parse as date-only strings to avoid timezone issues
    if (req.body.start_date) {
      req.body.start_date = req.body.start_date.toString().split('T')[0];
    }
    if (req.body.end_date) {
      req.body.end_date = req.body.end_date.toString().split('T')[0];
    }

    const result = await db.query(q, [JSON.stringify(req.body)]);
    const [data] = result.rows;

    if (data.project?.id) {
      const datesResult = await db.query(
        `SELECT to_char(p.start_date AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS start_date,
                to_char(p.end_date AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS end_date,
                t.user_id AS owner_id
         FROM projects p JOIN teams t ON t.id = p.team_id WHERE p.id = $1`,
        [req.params.id]
      );
      const dates = datesResult.rows[0];
      if (dates) {
        const previousDates = settingsBefore ? {
          start_date: typeof settingsBefore.start_date === "string" ? settingsBefore.start_date.slice(0, 10) : null,
          end_date: typeof settingsBefore.end_date === "string" ? settingsBefore.end_date.slice(0, 10) : null,
        } : null;
        notifyProjectDateChanges(req.params.id, dates.owner_id, previousDates, dates);
      }
      if (Object.prototype.hasOwnProperty.call(req.body, 'phase_assignees_enabled')) {
        await db.query(
          `
            UPDATE projects
            SET phase_assignees_enabled = $1
            WHERE id = $2
              AND team_id = $3
          `,
          [Boolean(req.body.phase_assignees_enabled), req.params.id, req.user?.team_id || null]
        );
      }

      if (Object.prototype.hasOwnProperty.call(req.body, 'auto_assign_subtask_phase')) {
        await db.query(
          `
            UPDATE projects
            SET auto_assign_subtask_phase = $1
            WHERE id = $2
              AND team_id = $3
          `,
          [Boolean(req.body.auto_assign_subtask_phase), req.params.id, req.user?.team_id || null]
        );
      }

      if (canUpdateProjectPrivacy && hasRestrictTasksToAssignee) {
        const nextRestrictTasksToAssignee = Boolean(req.body.restrict_tasks_to_assignee);

        await db.query(
          `
            UPDATE projects
            SET restrict_tasks_to_assignee = $1
            WHERE id = $2
              AND team_id = $3
          `,
          [nextRestrictTasksToAssignee, req.params.id, req.user?.team_id || null]
        );

        if (req.user?.organization_id && previousRestrictTasksToAssignee !== nextRestrictTasksToAssignee) {
          logAuditEvent({
            organizationId: req.user.organization_id,
            teamId: req.user.team_id || null,
            actor: actorFromSessionUser(req.user),
            eventType: AUDIT_EVENT_TYPE.PROJECT_PRIVACY_CHANGED.id,
            description: `Project "${data.project.name || req.params.id}" privacy (restrict tasks to assignee) changed`,
            oldValue: String(previousRestrictTasksToAssignee),
            newValue: String(nextRestrictTasksToAssignee),
          });
        }
      }

      // Phase 4: Owner/Admin may set finance_access on the PM assignment.
      if (canAssignPm && req.body.team_member_id) {
        const financeAccess =
          Object.prototype.hasOwnProperty.call(req.body, "finance_access")
            ? Boolean(req.body.finance_access)
            : true;
        await db.query(
          `
            UPDATE project_members
            SET finance_access = $1
            WHERE project_id = $2::UUID
              AND team_member_id = $3::UUID
              AND project_access_level_id = (
                SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER'
              )
          `,
          [financeAccess, req.params.id, req.body.team_member_id]
        );
      }

      await this.setProjectPriority(data.project.id, req.body.priority_id, req.user?.team_id || null);
      await logProjectSettingChanges(req.user, req.params.id, settingsBefore);
    }

    await ActivityLoggingService.logProjectUpdated(
      req.user?.team_id || "",
      req.params.id,
      req.user?.id || "",
      req.body.name
    );

    // Phase 6 — audit PM assign / remove / finance change + socket notify.
    if (canAssignPm) {
      const nextPmId = req.body.team_member_id || null;
      const nextFinance =
        nextPmId && Object.prototype.hasOwnProperty.call(req.body, "finance_access")
          ? Boolean(req.body.finance_access)
          : nextPmId
            ? true
            : null;

      if (previousPmId && !nextPmId) {
        await ActivityLoggingService.logProjectActivity({
          teamId: req.user?.team_id || "",
          projectId: req.params.id,
          userId: req.user?.id || "",
          i18nKey: LOG_I18N_KEYS.PROJECT_MANAGER_REMOVED,
          projectName: req.body.name,
        });
        emitProjectPermissionChanged({
          project_id: req.params.id,
          reason: "pm_removed",
        });
      } else if (nextPmId && nextPmId !== previousPmId) {
        await ActivityLoggingService.logProjectActivity({
          teamId: req.user?.team_id || "",
          projectId: req.params.id,
          userId: req.user?.id || "",
          i18nKey: LOG_I18N_KEYS.PROJECT_MANAGER_ASSIGNED,
          projectName: req.body.name,
        });
        emitProjectPermissionChanged({
          project_id: req.params.id,
          reason: "pm_assigned",
        });
      } else if (
        nextPmId &&
        nextPmId === previousPmId &&
        previousFinanceAccess !== null &&
        nextFinance !== null &&
        nextFinance !== previousFinanceAccess
      ) {
        await ActivityLoggingService.logProjectActivity({
          teamId: req.user?.team_id || "",
          projectId: req.params.id,
          userId: req.user?.id || "",
          i18nKey: LOG_I18N_KEYS.PROJECT_MANAGER_FINANCE_CHANGED,
          projectName: req.body.name,
          i18nParams: { financeAccess: nextFinance },
        });
        emitProjectPermissionChanged({
          project_id: req.params.id,
          reason: "finance_access_changed",
        });
      }
    }

    this.notifyProjecManagertUpdates(req.params.id, req.user as IPassportSession, req.body.project_manager ? req.body.project_manager.id : null);

    return res.status(200).send(new ServerResponse(true, data.project));
  }

  @HandleExceptions()
  public static async deleteById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Get project details before deletion for logging
    const getProjectQ = `SELECT name, color_code FROM projects WHERE id = $1 AND team_id = $2`;
    const projectResult = await db.query(getProjectQ, [req.params.id, req.user?.team_id || null]);
    
    if (projectResult.rows.length === 0) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const project = projectResult.rows[0];

    // Log project deletion
    await ActivityLoggingService.logProjectDeleted(
      req.user?.team_id || "",
      req.params.id,
      req.user?.id || "",
      project.name
    );

    // fire before the DELETEs below (the project row still exists at
    // this point), additive alongside ActivityLoggingService above.
    if (req.user?.organization_id) {
      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: AUDIT_EVENT_TYPE.PROJECT_DELETED.id,
        description: `Deleted project "${project.name}"`,
      });
    }

    // Explicitly delete all tasks first to avoid FK constraint errors on
    // databases where ON DELETE CASCADE may not have been applied yet.
    // Child records (subtasks, assignees, comments, etc.) cascade off tasks.
    await db.query(`DELETE FROM tasks WHERE project_id = $1`, [req.params.id]);

    // Delete the project — remaining related data (members, statuses, phases,
    // labels, files, etc.) is handled by DB-level cascade constraints.
    await db.query(`DELETE FROM projects WHERE id = $1 AND team_id = $2`, [req.params.id, req.user?.team_id || null]);
    
    return res.status(200).send(new ServerResponse(true, { 
      message: `Project "${project.name}" has been successfully deleted`,
      deleted_project: { 
        name: project.name, 
        color_code: project.color_code 
      }
    }));
  }

  @HandleExceptions()
  public static async getOverview(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT (SELECT COUNT(id)
              FROM tasks
              WHERE archived IS FALSE
                AND project_id = $1
                AND status_id IN
                    (SELECT id
                     FROM task_statuses
                     WHERE category_id =
                           (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE))) AS done_task_count,

             (SELECT COUNT(id)
              FROM tasks
              WHERE archived IS FALSE
                AND project_id = $1
                AND status_id IN
                    (SELECT id
                     FROM task_statuses
                     WHERE category_id IN
                           (SELECT id
                            FROM sys_task_status_categories
                            WHERE is_doing IS TRUE
                               OR is_todo IS TRUE))) AS pending_task_count
      FROM projects
      WHERE id = $1
        AND team_id = $2;
    `;
    const result = await db.query(q, [req.params.id, req.user?.team_id || null]);
    const [data] = result.rows;

    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async getOverviewMembers(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {archived} = req.query;
    const q = `
      SELECT team_member_id AS id,
             FALSE AS active,
             (SELECT COUNT(*)
              FROM tasks
              WHERE archived IS FALSE
                AND project_id = $1
                AND CASE
                      WHEN ($2 IS TRUE) THEN project_id IS NOT NULL
                      ELSE archived IS FALSE END) AS project_task_count,
             (SELECT COUNT(*)
              FROM tasks_assignees
                     INNER JOIN tasks t ON tasks_assignees.task_id = t.id
              WHERE CASE
                      WHEN ($2 IS TRUE) THEN t.project_id IS NOT NULL
                      ELSE archived IS FALSE END
                AND project_member_id = project_members.id) AS task_count,
             (SELECT COUNT(*)
              FROM tasks_assignees
                     INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                     INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE CASE
                      WHEN ($2 IS TRUE) THEN t.project_id IS NOT NULL
                      ELSE archived IS FALSE END
                AND project_member_id = project_members.id
                AND ts.category_id IN
                    (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE)) AS done_task_count,

             (SELECT COUNT(*)
              FROM tasks_assignees
                     INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                     INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE CASE
                      WHEN ($2 IS TRUE) THEN t.project_id IS NOT NULL
                      ELSE archived IS FALSE END
                AND project_member_id = project_members.id
                AND end_date::DATE < CURRENT_DATE::DATE
                AND t.status_id NOT IN (SELECT id
                                        FROM task_statuses
                                        WHERE category_id NOT IN
                                              (SELECT id FROM sys_task_status_categories WHERE is_done IS FALSE))) AS overdue_task_count,
             (SELECT COUNT(*)
              FROM tasks_assignees
                     INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                     INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE CASE
                      WHEN ($2 IS TRUE) THEN t.project_id IS NOT NULL
                      ELSE archived IS FALSE END
                AND project_member_id = project_members.id
                AND ts.category_id IN
                    (SELECT id
                     FROM sys_task_status_categories
                     WHERE is_doing IS TRUE
                        OR is_todo IS TRUE)) AS pending_task_count,
             (SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id),
             u.avatar_url,
             (SELECT team_member_info_view.email
              FROM team_member_info_view
              WHERE team_member_info_view.team_member_id = tm.id),
             (SELECT name FROM job_titles WHERE id = tm.job_title_id) AS job_title
      FROM project_members
             INNER JOIN team_members tm ON project_members.team_member_id = tm.id
             LEFT JOIN users u ON tm.user_id = u.id
      WHERE project_id = $1;
    `;
    const result = await db.query(q, [req.params.id, archived === "true"]);

    for (const item of result.rows) {
      item.progress =
        item.task_count > 0
          ? ((item.done_task_count / item.task_count) * 100).toFixed(0)
          : 0;
      item.contribution =
        item.project_task_count > 0
          ? ((item.task_count / item.project_task_count) * 100).toFixed(0)
          : 0;
      item.tasks = [];
    }

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getAllTasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    const {searchQuery, searchParams = [], size, offset} = this.toPaginationOptions(req.query, ["tasks.name"], false, 2);
    const userId = req.user?.id;
    // Use parameterized query for user ID
    const filterByMember = !canViewAllTeamProjects(req.user) ?
      ` AND is_member_of_project(p.id, $${searchParams.length + 1}, $1) ` : "";

    const isDueSoon = req.query.filter == "1";

    const dueSoon = isDueSoon ? "AND tasks.end_date IS NOT NULL" : "";
    const orderBy = isDueSoon ? "tasks.end_date DESC" : "p.name";
    // Use parameterized query for user ID
    const userIdParam = searchParams.length + 1;
    const assignedToMe = req.query.filter == "2" ? `
      AND tasks.id IN (SELECT task_id
        FROM tasks_assignees
        WHERE team_member_id = (SELECT id
                                FROM team_members
                                WHERE user_id = $${userIdParam}
                                  AND team_id = $1))
      ` : "";

    const limitParam = searchParams.length + (filterByMember ? 2 : 1) + 1;
    const offsetParam = limitParam + 1;

    const q = `
      SELECT ROW_TO_JSON(rec) AS projects
      FROM (SELECT COUNT(*) AS total,
                   (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                    FROM (SELECT tasks.id,
                                 tasks.name,
                                 p.team_id,
                                 p.name AS project_name,
                                 tasks.start_date,
                                 tasks.end_date,
                                 p.id AS project_id,
                                 p.color_code AS project_color,
                                 (SELECT name FROM task_statuses WHERE id = tasks.status_id) AS status,
                                 (SELECT color_code
                                  FROM sys_task_status_categories
                                  WHERE id = (SELECT category_id FROM task_statuses WHERE id = tasks.status_id)) AS status_color,
                                 (SELECT get_task_assignees(tasks.id)) AS names
                          FROM tasks
                                 INNER JOIN projects p ON tasks.project_id = p.id
                          WHERE tasks.archived IS FALSE
                            AND p.team_id = $1 AND p.id = ANY($${offsetParam + 1}::UUID[]) ${filterByMember} ${dueSoon} ${searchQuery} ${assignedToMe}
                          ORDER BY ${orderBy}
                          LIMIT $${limitParam} OFFSET $${offsetParam}) t) AS data
            FROM tasks
                   INNER JOIN projects p ON tasks.project_id = p.id
            WHERE tasks.archived IS FALSE
              AND p.team_id = $1 AND p.id = ANY($${offsetParam + 1}::UUID[]) ${filterByMember} ${dueSoon} ${searchQuery} ${assignedToMe}) rec;
    `;
    const queryParams: any[] = [req.user?.team_id || null, ...searchParams];
    if (filterByMember || assignedToMe) {
      queryParams.push(userId || null);
    }
    queryParams.push(size, offset);
    queryParams.push(visibleProjectIds);
    const result = await db.query(q, queryParams);
    const [data] = result.rows;

    for (const project of data?.projects.data || []) {
      project.progress = project.all_tasks_count > 0
        ? ((project.completed_tasks_count / project.all_tasks_count) * 100).toFixed(0) : 0;

      project.names = this.createTagList(project?.names);
      project.names.map((a: any) => a.color_code = getColor(a.name));
    }

    return res.status(200).send(new ServerResponse(true, data.projects || this.paginatedDatasetDefaultStruct));
  }

  @HandleExceptions()
  public static async getAllProjects(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    const q = `SELECT id AS value, name AS text
               FROM projects
               WHERE team_id = $1 AND id = ANY($2::UUID[])
               ORDER BY name;`;
    const result = await db.query(q, [req.user?.team_id || null, visibleProjectIds]);
    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async toggleFavorite(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Check current favorite status and get project name
    const checkQ = `SELECT 
                      p.name, 
                      EXISTS(SELECT 1 FROM favorite_projects WHERE user_id = $1 AND project_id = $2) AS is_favorite
                    FROM projects p 
                    WHERE p.id = $2 AND p.team_id = $3`;
    const checkResult = await db.query(checkQ, [req.user?.id, req.params.id, req.user?.team_id]);
    
    if (checkResult.rows.length === 0) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const project = checkResult.rows[0];
    const wasFavorite = project.is_favorite;
    
    const q = `SELECT toggle_favorite_project($1, $2);`;
    const result = await db.query(q, [req.user?.id, req.params.id]);

    // Log the favorite/unfavorite action
    const i18nKey = wasFavorite ? LOG_I18N_KEYS.PROJECT_UNFAVORITED : LOG_I18N_KEYS.PROJECT_FAVORITED;
    await ActivityLoggingService.logProjectActivity({
      teamId: req.user?.team_id || "",
      projectId: req.params.id,
      userId: req.user?.id || "",
      i18nKey,
      projectName: project.name
    });

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async toggleArchive(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Check current archive status and get project name
    const checkQ = `SELECT 
                      p.name, 
                      COALESCE(p.archived_for_team, FALSE) AS archived_for_team,
                      EXISTS(SELECT 1 FROM archived_projects WHERE user_id = $1 AND project_id = $2) AS is_archived
                    FROM projects p 
                    WHERE p.id = $2 AND p.team_id = $3`;
    const checkResult = await db.query(checkQ, [req.user?.id, req.params.id, req.user?.team_id]);
    
    if (checkResult.rows.length === 0) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const project = checkResult.rows[0];
    const wasArchived = project.is_archived;

    // A project archived for the team cannot be individually unarchived or toggled;
    // it must be restored for all members via toggleArchiveAll so quota is verified.
    if (project.archived_for_team) {
      return res.status(400).send(
        new ServerResponse(
          false,
          null,
          "This project is archived for the team and cannot be individually modified. Please restore it for all members."
        )
      );
    }
    
    const q = `SELECT toggle_archive_project($1, $2);`;
    const result = await db.query(q, [req.user?.id, req.params.id]);

    // Log the archive/unarchive action
    if (wasArchived) {
      await ActivityLoggingService.logProjectActivity({
        teamId: req.user?.team_id || "",
        projectId: req.params.id,
        userId: req.user?.id || "",
        i18nKey: LOG_I18N_KEYS.PROJECT_UNARCHIVED,
        projectName: project.name
      });
    } else {
      await ActivityLoggingService.logProjectArchived(
        req.user?.team_id || "",
        req.params.id,
        req.user?.id || "",
        project.name
      );
    }

    // toggle_archive_project() is a single flip, so "restored" is just
    // the wasArchived branch of the same toggle, not a separate endpoint.
    if (req.user?.organization_id) {
      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: wasArchived
          ? AUDIT_EVENT_TYPE.PROJECT_RESTORED.id
          : AUDIT_EVENT_TYPE.PROJECT_ARCHIVED.id,
        description: wasArchived
          ? `Restored project "${project.name}" from archive`
          : `Archived project "${project.name}"`,
      });
    }

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async toggleArchiveAll(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const checkResult = await db.query(
      `SELECT p.name,
              COALESCE(p.archived_for_team, FALSE) AS archived_for_team,
              EXISTS(SELECT 1 FROM archived_projects WHERE project_id = p.id) AS is_archived
       FROM projects p
       WHERE p.id = $1`,
      [req.params.id]
    );
    const project = checkResult.rows[0];

    if (!project) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const isRestoring = Boolean(project.archived_for_team);

    if (isRestoring && !isSelfHostedDeployment() && req.user?.subscription_status === "free") {
      const ownerId = req.user?.owner_id || (req.user?.team_id ? await getOwnerIdByTeam(req.user.team_id) : null);
      if (ownerId) {
        const client = await db.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`project-quota:${ownerId}`]);

          const limits = await getFreePlanSettings();
          const countRes = await client.query(
            `SELECT COUNT(*) FROM projects
             WHERE team_id IN (SELECT id FROM teams WHERE owner_id = $1)
               AND COALESCE(archived_for_team, FALSE) = FALSE`,
            [ownerId]
          );
          const projectsCount = countRes.rows[0]?.count || 0;
          const projectsLimit = parseInt(limits.projects_limit);

          if (parseInt(projectsCount) >= projectsLimit) {
            await client.query("ROLLBACK");
            return res.status(200).send(
              new ServerResponse(
                false,
                [],
                `Sorry, the free plan cannot have more than ${projectsLimit} projects.`
              )
            );
          }

          const q = `SELECT toggle_archive_all_projects($1);`;
          const result = await client.query(q, [req.params.id]);
          await client.query("COMMIT");

          if (req.user?.organization_id) {
            logAuditEvent({
              organizationId: req.user.organization_id,
              teamId: req.user.team_id || null,
              actor: actorFromSessionUser(req.user),
              eventType: AUDIT_EVENT_TYPE.PROJECT_RESTORED.id,
              description: `Restored project "${project.name}" for all members`,
            });
          }

          return res.status(200).send(new ServerResponse(true, result.rows[0]?.toggle_archive_all_projects || []));
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      }
    }

    const q = `SELECT toggle_archive_all_projects($1);`;
    const result = await db.query(q, [req.params.id]);
    const [data] = result.rows;

    if (req.user?.organization_id) {
      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: isRestoring
          ? AUDIT_EVENT_TYPE.PROJECT_RESTORED.id
          : AUDIT_EVENT_TYPE.PROJECT_ARCHIVED.id,
        description: isRestoring
          ? `Restored project "${project.name}" for all members`
          : `Archived project "${project.name}" for all members`,
      });
    }

    return res.status(200).send(new ServerResponse(true, data?.toggle_archive_all_projects || []));
  }

  public static async getProjectManager(projectId: string) {
    const q =  `SELECT team_member_id FROM project_members WHERE project_id = $1 AND project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'PROJECT_MANAGER')`;
    const result = await db.query(q, [projectId]);
    return result.rows || [];
  }

  public static async updateExistPhaseColors() {
    const q = `SELECT id, name FROM project_phases`;
    const phases = await db.query(q);

    phases.rows.forEach((phase) => {
      phase.color_code = getColor(phase.name);
    });

    const body = {
      phases: phases.rows
    };

    const q2 = `SELECT update_existing_phase_colors($1)`;
    await db.query(q2, [JSON.stringify(body)]);

  }

  public static async updateExistSortOrder() {
    const q = `SELECT id, project_id FROM project_phases ORDER BY name`;
    const phases = await db.query(q);

    const sortNumbers: any = {};

    phases.rows.forEach(phase => {
        const projectId = phase.project_id;

        if (!sortNumbers[projectId]) {
            sortNumbers[projectId] = 0;
        }

        phase.sort_number = sortNumbers[projectId]++;
    });

    const body = {
      phases: phases.rows
    };

    const q2 = `SELECT update_existing_phase_sort_order($1)`;
    await db.query(q2, [JSON.stringify(body)]);

  }

  @HandleExceptions()
  public static async getGrouped(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    // Use qualified field name for projects to avoid ambiguity
    const {searchQuery, searchParams = [], sortField, sortOrder, size, offset} = this.toPaginationOptions(req.query, ["projects.name"], false, 2);
    const groupBy = req.query.groupBy as string || "priority";
    const userId = req.user?.id;
    
    // Use parameterized queries for user ID
    // Calculate parameter offsets: team_id=$1, then searchParams, then categories, statuses, userId
    const teamIdParam = 1;
    let paramOffset = 2 + searchParams.length; // Start at 2 (after $1 for teamId)
    
    const categoriesResult = this.getFilterByCategoryWhereClosure(req.query.categories as string, paramOffset);
    const categories = categoriesResult.clause;
    paramOffset += categoriesResult.params.length;
    
    const statusesResult = this.getFilterByStatusWhereClosure(req.query.statuses as string, paramOffset);
    const statuses = statusesResult.clause;
    paramOffset += statusesResult.params.length;
    
    const prioritiesResult = this.getFilterByPriorityWhereClosure(req.query.priorities as string, paramOffset);
    const priorities = prioritiesResult.clause;
    paramOffset += prioritiesResult.params.length;

    const clientsResult = this.getFilterByClientWhereClosure(req.query.clients as string, paramOffset);
    const clients = clientsResult.clause;
    const clientsInner = clientsResult.innerClause;
    paramOffset += clientsResult.params.length;

    const projectTypesResult = this.getFilterByProjectTypeWhereClosure(
      req.query.project_types as string,
      paramOffset
    );
    const projectTypes = projectTypesResult.clause;
    paramOffset += projectTypesResult.params.length;

    const userIdParam = paramOffset;
    paramOffset++;
    
    const sizeParam = paramOffset;
    paramOffset++;
    
    const offsetParam = paramOffset;
    paramOffset++;
    
    const filterByMember = !canViewAllTeamProjects(req.user) ?
      ` AND is_member_of_project(projects.id, $${userIdParam}, $${teamIdParam}) ` : "";

    const isFavorites = req.query.filter === "1" ? ` AND EXISTS(SELECT user_id FROM favorite_projects WHERE user_id = $${userIdParam} AND project_id = projects.id)` : "";
    const isArchived = req.query.filter === "2"
      ? ` AND (COALESCE(projects.archived_for_team, FALSE) = TRUE OR EXISTS(SELECT user_id FROM archived_projects WHERE user_id = $${userIdParam} AND project_id = projects.id))`
      : ` AND COALESCE(projects.archived_for_team, FALSE) = FALSE AND NOT EXISTS(SELECT user_id FROM archived_projects WHERE user_id = $${userIdParam} AND project_id = projects.id)`;

    // Determine grouping field and join based on groupBy parameter
    let groupField = "";
    let groupName = "";
    let groupColor = "";
    let groupJoin = "";
    let groupByFields = "";
    let groupOrderBy = "";

    switch (groupBy) {
      case "client":
        groupField = "COALESCE(projects.client_id::text, 'no-client')";
        groupName = "COALESCE(clients.name, 'No Client')";
        groupColor = "'#688'";
        groupJoin = "LEFT JOIN clients ON projects.client_id = clients.id";
        groupByFields = "projects.client_id, clients.name";
        groupOrderBy = "COALESCE(clients.name, 'No Client')";
        break;
      case "status":
        groupField = "COALESCE(projects.status_id::text, 'no-status')";
        groupName = "COALESCE(sys_project_statuses.name, 'No Status')";
        groupColor = "COALESCE(sys_project_statuses.color_code, '#888')";
        groupJoin = "LEFT JOIN sys_project_statuses ON projects.status_id = sys_project_statuses.id";
        groupByFields = "projects.status_id, sys_project_statuses.name, sys_project_statuses.color_code";
        groupOrderBy = "COALESCE(sys_project_statuses.name, 'No Status')";
        break;
      case "priority":
        groupField = "COALESCE(projects.priority_id::text, 'no-priority')";
        groupName = "COALESCE(sys_project_priorities.name, 'No Priority')";
        groupColor = "COALESCE(sys_project_priorities.color_code, '#888')";
        groupJoin = "LEFT JOIN sys_project_priorities ON projects.priority_id = sys_project_priorities.id";
        groupByFields = "projects.priority_id, sys_project_priorities.name, sys_project_priorities.color_code, sys_project_priorities.value";
        groupOrderBy = "COALESCE(sys_project_priorities.value, -1) DESC";
        break;
      case "category":
      default:
        groupField = "COALESCE(projects.category_id::text, 'uncategorized')";
        groupName = "COALESCE(project_categories.name, 'Uncategorized')";
        groupColor = "COALESCE(project_categories.color_code, '#888')";
        groupJoin = "LEFT JOIN project_categories ON projects.category_id = project_categories.id";
        groupByFields = "projects.category_id, project_categories.name, project_categories.color_code";
        groupOrderBy = "COALESCE(project_categories.name, 'Uncategorized')";
    }

    // Validate and sanitize sort field
    const safeSortField = this.validateAndMapSortField(sortField, "projects.name");
    const safeSortOrder = (sortOrder === "desc" || sortOrder === "DESC") ? "DESC" : "ASC";
    
    // Ensure sortField is properly qualified for the inner project query
    // Replace "projects." with "p2." for the inner query
    const innerSortField = safeSortField.replace(/\bprojects\./g, "p2.");

    const q = `
      SELECT ROW_TO_JSON(rec) AS groups
      FROM (
        SELECT COUNT(DISTINCT ${groupField}) AS total_groups,
               COUNT(*) AS total_projects,
               (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(group_data))), '[]'::JSON)
                FROM (
                  SELECT ${groupField} AS group_key,
                         ${groupName} AS group_name,
                         ${groupColor} AS group_color,
                         COUNT(*) AS project_count,
                         (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(project_data))), '[]'::JSON)
                          FROM (
                            SELECT p2.id,
                                   p2.name,
                                   (SELECT sys_project_statuses.name FROM sys_project_statuses WHERE sys_project_statuses.id = p2.status_id) AS status,
                                   (SELECT sys_project_statuses.color_code FROM sys_project_statuses WHERE sys_project_statuses.id = p2.status_id) AS status_color,
                                   (SELECT sys_project_statuses.icon FROM sys_project_statuses WHERE sys_project_statuses.id = p2.status_id) AS status_icon,
                                   EXISTS(SELECT user_id
                                          FROM favorite_projects
                                          WHERE user_id = $${userIdParam}
                                            AND project_id = p2.id) AS favorite,
                                   EXISTS(SELECT user_id
                                          FROM archived_projects
                                          WHERE user_id = $${userIdParam}
                                            AND project_id = p2.id) AS archived,
                                   p2.color_code,
                                   p2.start_date,
                                   p2.end_date,
                                   p2.project_type,
                                   p2.category_id,
                                   to_jsonb(p2)->>'worklenz_id' AS worklenz_id,
                                   (SELECT COUNT(*)
                                    FROM tasks
                                    WHERE archived IS FALSE
                                      AND project_id = p2.id) AS all_tasks_count,
                                   (SELECT COUNT(*)
                                    FROM tasks
                                    WHERE archived IS FALSE
                                      AND project_id = p2.id
                                      AND status_id IN (SELECT task_statuses.id
                                                        FROM task_statuses
                                                        WHERE task_statuses.project_id = p2.id
                                                          AND task_statuses.category_id IN
                                                              (SELECT sys_task_status_categories.id FROM sys_task_status_categories WHERE sys_task_status_categories.is_done IS TRUE))) AS completed_tasks_count,
                                   (SELECT COUNT(*)
                                    FROM project_members
                                    WHERE project_members.project_id = p2.id) AS members_count,
                                   (SELECT get_project_members(p2.id)) AS names,
                                   (SELECT clients.name FROM clients WHERE clients.id = p2.client_id) AS client_name,
                                   (SELECT users.name FROM users WHERE users.id = p2.owner_id) AS project_owner,
                                   (SELECT project_categories.name FROM project_categories WHERE project_categories.id = p2.category_id) AS category_name,
                                   (SELECT project_categories.color_code
                                    FROM project_categories
                                    WHERE project_categories.id = p2.category_id) AS category_color,
                                   p2.priority_id,
                                   (SELECT sys_project_priorities.name FROM sys_project_priorities WHERE sys_project_priorities.id = p2.priority_id) AS priority_name,
                                   (SELECT sys_project_priorities.color_code FROM sys_project_priorities WHERE sys_project_priorities.id = p2.priority_id) AS priority_color,
                                   (SELECT sys_project_priorities.color_code_dark FROM sys_project_priorities WHERE sys_project_priorities.id = p2.priority_id) AS priority_color_dark,
                                   ((SELECT project_members.team_member_id as team_member_id
                                      FROM project_members
                                      WHERE project_members.project_id = p2.id
                                        AND project_members.project_access_level_id = (SELECT project_access_levels.id FROM project_access_levels WHERE project_access_levels.key = 'PROJECT_MANAGER')
                                      ORDER BY project_members.created_at
                                      LIMIT 1)) AS project_manager_team_member_id,
                                   (SELECT project_members.default_view
                                      FROM project_members
                                      WHERE project_members.project_id = p2.id
                                        AND project_members.team_member_id = (SELECT id FROM team_members WHERE user_id = $${userIdParam} AND team_id = $${teamIdParam} LIMIT 1)) AS team_member_default_view,
                                   (SELECT CASE
                                             WHEN ((SELECT MAX(tasks.updated_at)
                                                    FROM tasks
                                                    WHERE tasks.archived IS FALSE
                                                      AND tasks.project_id = p2.id) >
                                                   p2.updated_at)
                                               THEN (SELECT MAX(tasks.updated_at)
                                                     FROM tasks
                                                     WHERE tasks.archived IS FALSE
                                                       AND tasks.project_id = p2.id)
                                             ELSE p2.updated_at END) AS updated_at
                            FROM projects p2
                            ${groupJoin.replace(/\bprojects\./g, "p2.")}
                            WHERE p2.team_id = $1
                              AND p2.id = ANY($${offsetParam + 1}::UUID[])
                              AND ${groupField.replace(/\bprojects\./g, "p2.")} = ${groupField}
                              ${categories.replace(/\bprojects\./g, "p2.")}
                              ${statuses.replace(/\bprojects\./g, "p2.")}
                              ${priorities.replace(/\bprojects\./g, "p2.")}
                              ${clientsInner}
                              ${projectTypes.replace(/\bprojects\./g, "p2.")}
                              ${isArchived.replace(/\bprojects\./g, "p2.")}
                              ${isFavorites.replace(/\bprojects\./g, "p2.")}
                              ${filterByMember.replace(/\bprojects\./g, "p2.")}
                              ${searchQuery.replace(/\bprojects\./g, "p2.")}
                            ORDER BY ${innerSortField} ${safeSortOrder}
                          ) project_data
                         ) AS projects
                  FROM projects
                  ${groupJoin}
                  WHERE projects.team_id = $${teamIdParam} AND projects.id = ANY($${offsetParam + 1}::UUID[]) ${categories} ${statuses} ${priorities} ${clients} ${projectTypes} ${isArchived} ${isFavorites} ${filterByMember} ${searchQuery}
                  GROUP BY ${groupByFields}
                  ORDER BY ${groupOrderBy}
                  LIMIT $${sizeParam}::INTEGER OFFSET $${offsetParam}::INTEGER
                ) group_data
               ) AS data
        FROM projects
        ${groupJoin}
        WHERE projects.team_id = $${teamIdParam} AND projects.id = ANY($${offsetParam + 1}::UUID[]) ${categories} ${statuses} ${priorities} ${clients} ${projectTypes} ${isArchived} ${isFavorites} ${filterByMember} ${searchQuery}
      ) rec;
    `;

    // Build parameter array: team_id, searchParams, categories params, statuses params,
    // priorities params, clients params, project_types params, userId, size, offset.
    // Order MUST match the order the paramOffset was advanced above.
    const queryParams: any[] = [
      req.user?.team_id || null,
      ...searchParams,
      ...categoriesResult.params,
      ...statusesResult.params,
      ...prioritiesResult.params,
      ...clientsResult.params,
      ...projectTypesResult.params,
      userId
    ];
    queryParams.push(size, offset);
    queryParams.push(visibleProjectIds);
    const result = await db.query(q, queryParams);
    const [data] = result.rows;

    // Process the grouped data
    for (const group of data?.groups.data || []) {
      for (const project of group.projects || []) {
        project.progress = project.all_tasks_count > 0
          ? ((project.completed_tasks_count / project.all_tasks_count) * 100).toFixed(0) : 0;

        project.updated_at_string = moment(project.updated_at).fromNow();

        project.names = this.createTagList(project?.names);
        project.names.map((a: any) => a.color_code = getColor(a.name));

        if (project.project_manager_team_member_id) {
          project.project_manager = {
            id: project.project_manager_team_member_id
          };
        }
      }
    }

    return res.status(200).send(new ServerResponse(true, data?.groups || { total_groups: 0, total_projects: 0, data: [] }));
  }

}
