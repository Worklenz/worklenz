import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import HandleExceptions from "../../decorators/handle-exceptions";
import db from "../../config/db";
import WorklenzControllerBase from "../worklenz-controller-base";
import { LOG_DESCRIPTIONS, LOG_I18N_KEYS } from "../../shared/constants";
import { generateProjectKey } from "../../utils/generate-project-key";
import { NotificationsService } from "../../services/notifications/notifications.service";
import { IPassportSession } from "../../interfaces/passport-session";
import { SocketEvents } from "../../socket.io/events";
import { IO } from "../../shared/io";
import { notifyProjectDateChanges } from "../../shared/project-date-notifications";
import { getFreePlanSettings } from "../../shared/paddle-utils";
import { isSelfHostedDeployment } from "../../shared/deployment-mode";
import { ActivityLoggingService } from "../../services/activity-logging.service";
import { canUseFeature } from "../../shared/entitlements/gates";
import { getProjectAccessForRequest } from "../../shared/project-access";
import { actorFromSessionUser, logAuditEvent } from "../../services/audit-log.service";
import { captureProjectSettings, logProjectSettingChanges } from "../../services/project-settings-audit.service";
import { AUDIT_EVENT_TYPE } from "../../shared/audit-log-constants";
import { emitProjectPermissionChanged } from "../../shared/pm-lifecycle";
import { getProjectManager, setProjectPriority } from "./projects-data";

/** Project lifecycle: create, update and delete. */
export default class ProjectsManageController extends WorklenzControllerBase {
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

    let data: { project?: { id?: string; project_type?: string } };
    if (!isSelfHostedDeployment() && req.user?.subscription_status === "free" && req.user?.owner_id) {
      const ownerId = req.user.owner_id;
      const limits = await getFreePlanSettings();
      const projectsLimit = parseInt(String(limits.projects_limit), 10);

      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`project-quota:${ownerId}`]);

        const countRes = await client.query(
          `SELECT COUNT(*) FROM projects
           WHERE team_id IN (SELECT id FROM teams WHERE owner_id = $1)
             AND COALESCE(archived_for_team, FALSE) = FALSE`,
          [ownerId]
        );
        const projectsCount = parseInt(String(countRes.rows[0]?.count ?? 0), 10);

        if (projectsCount >= projectsLimit) {
          await client.query("ROLLBACK");
          return res.status(200).send(new ServerResponse(false, [], `Sorry, the free plan cannot have more than ${projectsLimit} projects.`));
        }

        const result = await client.query(q, [JSON.stringify(req.body)]);
        [data] = result.rows;
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    } else {
      const result = await db.query(q, [JSON.stringify(req.body)]);
      [data] = result.rows;
    }

    // Log project creation after successful database operation
    if (data.project?.id) {
      await setProjectPriority(data.project.id, req.body.priority_id, req.user?.team_id || null);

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

  @HandleExceptions({
    raisedExceptions: {
      "PROJECT_EXISTS_ERROR": `Project with "{0}" name already exists. Please choose a different project name.`,
      "MEMBER_DIFFERENT_ACCESS_LEVEL": "Guest users cannot also be regular team members, and vice versa. This user already has a conflicting access level in another project. To change their role, first remove them from all projects within this team."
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
    // Preserve current PM when the caller cannot assign PMs.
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
      const managers = await getProjectManager(req.params.id);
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

      await setProjectPriority(data.project.id, req.body.priority_id, req.user?.team_id || null);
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

}
