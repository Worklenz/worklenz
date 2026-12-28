import moment from "moment";
import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import {ServerResponse} from "../../models/server-response";
import HandleExceptions from "../../decorators/handle-exceptions";
import db from "../../config/db";
import WorklenzControllerBase from "../worklenz-controller-base";
import {getColor} from "../../shared/utils";
import { getProjectAccessForRequest } from "../../shared/project-access";
import { getProjectRolePermissionFlags } from "../../shared/project-role-permissions";
import { stripProjectFinanceFields } from "../../shared/strip-finance-fields";
import { mapMemberSortField, toSqlSortOrder } from "./projects-sql-filters";
import { PROJECT_HAS_SAVED_SHARING_SQL } from "../../services/client-portal-v2/project-core";

/** A single project's details, overview and member lists. */
export default class ProjectsDetailsController extends WorklenzControllerBase {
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
             (SELECT company_name FROM clients WHERE id = projects.client_id) AS client_company_name,
             COALESCE((SELECT portal_enabled FROM project_client_settings WHERE project_id = projects.id), FALSE) AS client_portal_enabled,
             ${PROJECT_HAS_SAVED_SHARING_SQL('projects.id')} AS client_portal_has_sharing,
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
        const { resolveProjectCategoryOrder } = await import('../../shared/status-category-order');
        data.status_category_order = await resolveProjectCategoryOrder(req.params.id);
      } catch (_err) {
        // If resolution fails, leave raw value in place; do not crash the response.
      }
    }

    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async getMembersByProjectId(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {sortField, sortOrder, size, offset} = this.toPaginationOptions(req.query, "name");
    
    // Validate and sanitize sort field
    const safeSortField = mapMemberSortField(sortField, "name");
    const safeSortOrder = toSqlSortOrder(sortOrder);
    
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

}
