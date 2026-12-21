import moment from "moment";
import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import {ServerResponse} from "../../models/server-response";
import HandleExceptions from "../../decorators/handle-exceptions";
import db from "../../config/db";
import WorklenzControllerBase from "../worklenz-controller-base";
import {getColor} from "../../shared/utils";
import { NON_GUEST_ACCESS_JOIN, NON_GUEST_ACCESS_PREDICATE } from "../../shared/guest-access-sql";
import { getVisibleProjectIds } from "../../shared/project-role-permissions";
import {
  buildCategoryFilter,
  buildClientFilter,
  buildPriorityFilter,
  buildProjectTypeFilter,
  buildStatusFilter,
  isNullableLookupSort,
  mapProjectSortField,
  toSqlSortOrder,
} from "./projects-sql-filters";

/** Project listings: the projects page (flat and grouped), "my projects" and pickers. */
export default class ProjectsListController extends WorklenzControllerBase {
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

  @HandleExceptions()
  public static async getMyProjects(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    const {searchQuery, searchParams = [], size, offset} = this.toPaginationOptions(req.query, "name", false, 2);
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
                                        WHERE user_id = $${userIdParam}
                                          AND project_id = projects.id) AS favorite,
                                 EXISTS(SELECT user_id
                                        FROM archived_projects
                                        WHERE user_id = $${userIdParam}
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
    const result = await db.query(q, [req.user?.team_id || null, ...searchParams, userId || null, size, offset, visibleProjectIds]);
    const [data] = result.rows;
    const projects = Array.isArray(data?.projects?.data) ? data.projects.data : [];
    for (const project of projects) {
      project.progress = project.all_tasks_count > 0
        ? ((project.completed_tasks_count / project.all_tasks_count) * 100).toFixed(0) : 0;

    }
    return res.status(200).send(new ServerResponse(true, data?.projects || this.paginatedDatasetDefaultStruct));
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
    // $3 = caller's team_member_id (bound, never interpolated into the SQL text).
    const queryParams: any[] = [req.user?.team_id || null, userId || null, req.user?.team_member_id || null];
    let paramOffset = 4;

    let filterByMember = "";
    let isFavorites = "";
    let isArchived = "";

    if (!req.user?.owner && !req.user?.is_admin) {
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

    const categoriesResult = buildCategoryFilter(req.query.categories as string, paramOffset);
    if (categoriesResult.params.length > 0) {
      queryParams.push(...categoriesResult.params);
      paramOffset += categoriesResult.params.length;
    }

    const statusesResult = buildStatusFilter(req.query.statuses as string, paramOffset);
    if (statusesResult.params.length > 0) {
      queryParams.push(...statusesResult.params);
      paramOffset += statusesResult.params.length;
    }

    const prioritiesResult = buildPriorityFilter(req.query.priorities as string, paramOffset);
    if (prioritiesResult.params.length > 0) {
      queryParams.push(...prioritiesResult.params);
      paramOffset += prioritiesResult.params.length;
    }

    const clientsResult = buildClientFilter(req.query.clients as string, paramOffset);
    if (clientsResult.params.length > 0) {
      queryParams.push(...clientsResult.params);
      paramOffset += clientsResult.params.length;
    }

    const projectTypesResult = buildProjectTypeFilter(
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
    const safeSortField = mapProjectSortField(sortField, "name");
    const safeSortOrder = toSqlSortOrder(sortOrder);

    // Special handling for CLIENT and CATEGORY sorts: put NULLs/empty values last
    // and sort non-empty values normally
    const orderByClause = isNullableLookupSort(safeSortField)
      ? `(${safeSortField} IS NOT NULL) DESC, ${safeSortField} ${safeSortOrder} NULLS LAST`
      : `${safeSortField} ${safeSortOrder} NULLS LAST`;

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
                                      AND team_member_id = $3) AS team_member_default_view,

                                  EXISTS(
                                    SELECT 1
                                    FROM project_members pm
                                    WHERE pm.project_id = projects.id
                                      AND pm.team_member_id = $3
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

    for (const project of data?.projects?.data || []) {
      this.decorateProjectRow(project);
    }

    return res.status(200).send(new ServerResponse(true, data?.projects || this.paginatedDatasetDefaultStruct));
  }

  @HandleExceptions()
  public static async getAllTasks(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const visibleProjectIds = await getVisibleProjectIds(req.user?.id, req.user?.team_id);
    const {searchQuery, searchParams = [], size, offset} = this.toPaginationOptions(req.query, ["tasks.name"], false, 2);
    const userId = req.user?.id;
    // $1 = team_id, $2..$(n+1) = search patterns, then user_id, limit, offset, visible ids.
    const userIdParam = searchParams.length + 2;
    const filterByMember = !req.user?.owner && !req.user?.is_admin ?
      ` AND is_member_of_project(p.id, $${userIdParam}, $1) ` : "";

    const isDueSoon = req.query.filter == "1";

    const dueSoon = isDueSoon ? "AND tasks.end_date IS NOT NULL" : "";
    const orderBy = isDueSoon ? "tasks.end_date DESC" : "p.name";
    const assignedToMe = req.query.filter == "2" ? `
      AND tasks.id IN (SELECT task_id
        FROM tasks_assignees
        WHERE team_member_id = (SELECT id
                                FROM team_members
                                WHERE user_id = $${userIdParam}
                                  AND team_id = $1))
      ` : "";

    // user_id is bound only when a clause references it (Postgres rejects untyped unused params).
    const needsUserId = Boolean(filterByMember || assignedToMe);
    const limitParam = needsUserId ? userIdParam + 1 : userIdParam;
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
    if (needsUserId) queryParams.push(userId || null);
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

    return res.status(200).send(new ServerResponse(true, data?.projects || this.paginatedDatasetDefaultStruct));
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
    
    const categoriesResult = buildCategoryFilter(req.query.categories as string, paramOffset);
    const categories = categoriesResult.clause;
    paramOffset += categoriesResult.params.length;
    
    const statusesResult = buildStatusFilter(req.query.statuses as string, paramOffset);
    const statuses = statusesResult.clause;
    paramOffset += statusesResult.params.length;
    
    const prioritiesResult = buildPriorityFilter(req.query.priorities as string, paramOffset);
    const priorities = prioritiesResult.clause;
    paramOffset += prioritiesResult.params.length;

    const clientsResult = buildClientFilter(req.query.clients as string, paramOffset);
    const clients = clientsResult.clause;
    const clientsInner = clientsResult.innerClause;
    paramOffset += clientsResult.params.length;

    const projectTypesResult = buildProjectTypeFilter(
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
    
    const filterByMember = !req.user?.owner && !req.user?.is_admin ?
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
    const safeSortField = mapProjectSortField(sortField, "projects.name");
    const safeSortOrder = toSqlSortOrder(sortOrder);
    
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
    for (const group of data?.groups?.data || []) {
      for (const project of group.projects || []) {
        this.decorateProjectRow(project);
      }
    }

    return res.status(200).send(new ServerResponse(true, data?.groups || { total_groups: 0, total_projects: 0, data: [] }));
  }

  /** Adds the derived fields the projects page expects to a raw project row. */
  private static decorateProjectRow(project: any): void {
    project.progress = project.all_tasks_count > 0
      ? ((project.completed_tasks_count / project.all_tasks_count) * 100).toFixed(0) : 0;

    project.updated_at_string = moment(project.updated_at).fromNow();

    project.names = this.createTagList(project?.names);
    for (const member of project.names) member.color_code = getColor(member.name);

    if (project.project_manager_team_member_id) {
      project.project_manager = { id: project.project_manager_team_member_id };
    }
  }
}
