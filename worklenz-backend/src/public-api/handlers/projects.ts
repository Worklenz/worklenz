import { Response } from "express";
import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { actorFromSessionUser } from "../../services/audit-log.service";
import {
  createProjectFromCustomTemplate,
  CustomTemplateImportError,
} from "../../services/create-project-from-template.service";
import {
  createProjectRecord,
  ProjectCreateError,
} from "../../services/project-create.service";
import { isSelfHostedDeployment } from "../../shared/deployment-mode";
import { resolveProjectCategoryOrder } from "../../shared/status-category-order";
import { hasTeamAdminPrivileges } from "../../shared/team-permissions";
import { userCanCreateProjectsFromTemplates } from "../../shared/template-create-access";
import { log_error } from "../../shared/utils";
import { PublicApiError } from "../errors";
import { markPublicApiCommitted } from "../idempotency";
import { cursorTimestampSql, decodeCursor, encodeCursor, toDateOnly, toIsoUtc } from "../pagination";
import { plainText, searchPatterns, toStoredText } from "../text";
import { assertStoredLength, MAX_PROJECT_NAME_LENGTH, MAX_PROJECT_NOTES_LENGTH, createProjectBodySchema,
  listProjectsQuerySchema,
  parseOrThrow,
  projectIdParamSchema,
} from "../validation";
import { assertWritableMember } from "./guards";
import { canViewProject, getAccessibleProjectIds } from "./visibility";

const PROJECT_SORT_KEY = "created_at_desc";
const DEFAULT_PROJECT_COLOR = "#1890ff";

interface IProjectDbRow {
  cursor_at?: string;
  id: string;
  key: string;
  name: string;
  color_code: string | null;
  status_id: string | null;
  status_name: string | null;
  client_id: string | null;
  client_name: string | null;
  owner_id: string | null;
  owner_name: string | null;
  start_date: Date | string | null;
  end_date: Date | string | null;
  archived: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

interface IStatusDbRow {
  id: string;
  name: string;
  color_code: string | null;
  category_id: string;
  category_name: string;
  is_todo: boolean;
  is_doing: boolean;
  is_done: boolean;
  sort_order: number;
}

export const PROJECT_SELECT_COLUMNS = `p.id,
            p.key,
            p.name,
            p.color_code,
            p.status_id,
            sps.name AS status_name,
            p.client_id,
            c.name AS client_name,
            p.owner_id,
            u.name AS owner_name,
            p.start_date,
            p.end_date,
            (COALESCE(p.archived_for_team, FALSE) = TRUE OR EXISTS (
              SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $2
            )) AS archived,
            p.created_at,
            p.updated_at`;

export const PROJECT_FROM_JOINS = `FROM projects p
       LEFT JOIN sys_project_statuses sps ON sps.id = p.status_id
       LEFT JOIN clients c ON c.id = p.client_id AND c.deleted_at IS NULL
       LEFT JOIN users u ON u.id = p.owner_id`;

export const serializeProject = (row: IProjectDbRow) => ({
  id: row.id,
  key: row.key,
  name: plainText(row.name),
  color: row.color_code ?? null,
  status: row.status_id ? { id: row.status_id, name: plainText(row.status_name) } : null,
  client: row.client_id && row.client_name ? { id: row.client_id, name: plainText(row.client_name) } : null,
  owner: row.owner_id ? { id: row.owner_id, name: plainText(row.owner_name) } : null,
  start_date: toDateOnly(row.start_date),
  end_date: toDateOnly(row.end_date),
  archived: Boolean(row.archived),
  created_at: toIsoUtc(row.created_at),
  updated_at: toIsoUtc(row.updated_at),
});

export const getProjectByIdForPublicApi = async (
  teamId: string,
  userId: string,
  projectId: string
) => {
  const result = await db.query(
    `SELECT ${PROJECT_SELECT_COLUMNS}
       ${PROJECT_FROM_JOINS}
      WHERE p.team_id = $1
        AND p.id = $3
      LIMIT 1`,
    [teamId, userId, projectId]
  );
  const row = result.rows[0] as IProjectDbRow | undefined;
  return row ? serializeProject(row) : null;
};

export const listProjects = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  const query = parseOrThrow(listProjectsQuerySchema, req.query);
  const cursor = decodeCursor(query.cursor, PROJECT_SORT_KEY);

  const visibleProjectIds = await getAccessibleProjectIds(user);
  if (!visibleProjectIds.length) {
    return res.status(200).json({ data: [], next_cursor: null });
  }

  const params: unknown[] = [auth.teamId, user.id, visibleProjectIds];
  const conditions: string[] = [
    "p.team_id = $1",
    "p.id = ANY($3::UUID[])",
  ];

  if (!query.include_archived) {
    conditions.push("COALESCE(p.archived_for_team, FALSE) = FALSE");
    conditions.push(
      "NOT EXISTS (SELECT 1 FROM archived_projects ap WHERE ap.project_id = p.id AND ap.user_id = $2)"
    );
  }

  if (query.status_id) {
    params.push(query.status_id);
    conditions.push(`p.status_id = $${params.length}`);
  }

  if (query.client_id) {
    params.push(query.client_id);
    conditions.push(`p.client_id = $${params.length}`);
  }

  if (query.search) {
    params.push(searchPatterns(query.search));
    conditions.push(`(p.name ILIKE ANY($${params.length}::text[]) OR p.key ILIKE ANY($${params.length}::text[]))`);
  }

  if (cursor) {
    params.push(cursor.t, cursor.id);
    conditions.push(
      `(p.created_at < $${params.length - 1}::timestamptz OR (p.created_at = $${params.length - 1}::timestamptz AND p.id < $${params.length}::uuid))`
    );
  }

  params.push(query.limit + 1);
  const limitParam = params.length;

  const result = await db.query(
    `SELECT ${cursorTimestampSql("p.created_at")} AS cursor_at,
            ${PROJECT_SELECT_COLUMNS}
       ${PROJECT_FROM_JOINS}
      WHERE ${conditions.join(" AND ")}
      ORDER BY p.created_at DESC, p.id DESC
      LIMIT $${limitParam}`,
    params
  );

  const rows = result.rows as IProjectDbRow[];
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];

  return res.status(200).json({
    data: page.map(serializeProject),
    next_cursor: hasMore && last?.cursor_at ? encodeCursor(PROJECT_SORT_KEY, last.cursor_at, last.id) : null,
  });
};

export const createProject = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  await assertWritableMember(user, auth.teamId);

  if (!hasTeamAdminPrivileges(user)) {
    throw new PublicApiError(403, "forbidden", "You do not have permission to create projects.");
  }

  const body = parseOrThrow(createProjectBodySchema, req.body);

  const sanitizedName = toStoredText(body.name);
  if (!sanitizedName) {
    throw new PublicApiError(
      400,
      "invalid_request",
      "Project name cannot be empty."
    );
  }

  const sanitizedNotes =
    body.notes === undefined || body.notes === null
      ? null
      : toStoredText(body.notes) || null;
  assertStoredLength("name", sanitizedName, MAX_PROJECT_NAME_LENGTH);
  if (sanitizedNotes) assertStoredLength("notes", sanitizedNotes, MAX_PROJECT_NOTES_LENGTH);
  const colorCode = body.color ?? DEFAULT_PROJECT_COLOR;
  const explicitKey = body.key ? body.key.trim().toUpperCase() : null;

  // Validate status_id before creating anything (including from a template).
  let statusId: string | null = body.status_id ?? null;
  if (statusId) {
    const statusCheck = await db.query(
      `SELECT id FROM sys_project_statuses WHERE id = $1::UUID LIMIT 1`,
      [statusId]
    );
    if (!statusCheck.rows.length) {
      throw new PublicApiError(400, "invalid_request", "Invalid status_id.");
    }
  } else if (!body.template_id) {
    const defaultStatusResult = await db.query(
      `SELECT id FROM sys_project_statuses ORDER BY is_default DESC NULLS LAST, sort_order ASC LIMIT 1`
    );
    statusId = (defaultStatusResult.rows[0]?.id as string | undefined) ?? null;
    if (!statusId) {
      throw new PublicApiError(400, "invalid_request", "No project statuses are configured in this workspace.");
    }
  }

  // Validate client_id belongs to this team before calling either creation path.
  if (body.client_id) {
    const clientCheck = await db.query(
      `SELECT id FROM clients WHERE id = $1::UUID AND team_id = $2::UUID AND deleted_at IS NULL LIMIT 1`,
      [body.client_id, auth.teamId]
    );
    if (!clientCheck.rows.length) {
      throw new PublicApiError(404, "not_found", "Client not found.");
    }
  }

  if (explicitKey) {
    const keyCheck = await db.query(
      `SELECT 1 FROM projects WHERE team_id = $1::UUID AND key = $2 LIMIT 1`,
      [auth.teamId, explicitKey]
    );
    if (keyCheck.rows.length) {
      throw new PublicApiError(409, "conflict", `The project key "${explicitKey}" is already in use.`);
    }
  }

  let projectId: string;

  if (body.template_id) {
    if (!userCanCreateProjectsFromTemplates(user)) {
      throw new PublicApiError(
        403,
        "forbidden",
        "You do not have permission to create projects from templates."
      );
    }

    try {
      const result = await createProjectFromCustomTemplate({
        teamId: auth.teamId,
        actorUserId: user.id,
        templateId: body.template_id,
        name: sanitizedName,
        clientId: body.client_id ?? null,
        colorCode,
        startDate: body.start_date ?? null,
      });
      projectId = result.projectId;
    } catch (error) {
      if (error instanceof CustomTemplateImportError) {
        const code =
          error.status === 404
            ? "not_found"
            : error.status === 409
              ? "conflict"
              : error.status === 403
                ? "forbidden"
                : "invalid_request";
        throw new PublicApiError(error.status, code, error.message);
      }
      throw error;
    }

    // Apply optional overrides supported by POST /v1/projects that the template service
    // does not accept directly. If they fail, the project is removed, as a failed import does.
    const updates: string[] = [];
    const params: unknown[] = [projectId, auth.teamId];
    if (explicitKey) {
      params.push(explicitKey);
      updates.push(`key = $${params.length}`);
    }
    if (body.status_id) {
      params.push(body.status_id);
      updates.push(`status_id = $${params.length}::UUID`);
    }
    if (body.end_date !== undefined) {
      params.push(body.end_date ? `${body.end_date}T23:59:59.000Z` : null);
      updates.push(`end_date = $${params.length}::TIMESTAMPTZ`);
    }
    if (body.notes !== undefined) {
      params.push(sanitizedNotes);
      updates.push(`notes = $${params.length}`);
    }
    if (updates.length > 0) {
      try {
        await db.query(
          `UPDATE projects SET ${updates.join(", ")} WHERE id = $1::UUID AND team_id = $2::UUID`,
          params
        );
      } catch (error) {
        try {
          await db.query(`DELETE FROM projects WHERE id = $1::UUID AND team_id = $2::UUID`, [projectId, auth.teamId]);
        } catch (cleanupError) {
          log_error(cleanupError);
          // The project is still there, so a retry must not create a second one.
          markPublicApiCommitted(res);
        }
        // 23505: another project took the key after the check above.
        if (explicitKey && (error as { code?: string }).code === "23505") {
          throw new PublicApiError(409, "conflict", `The project key "${explicitKey}" is already in use.`);
        }
        throw error;
      }
    }
    markPublicApiCommitted(res);
  } else {
    try {
      const { project } = await createProjectRecord({
        teamId: auth.teamId,
        userId: user.id,
        organizationId: auth.organizationId,
        actor: actorFromSessionUser(user),
        clientId: body.client_id ?? null,
        explicitKey,
        freePlan: {
          isFreePlan: !isSelfHostedDeployment() && user.subscription_status === "free",
          ownerId: user.owner_id,
        },
        payload: {
          name: sanitizedName,
          color_code: colorCode,
          status_id: statusId,
          notes: sanitizedNotes,
          start_date: body.start_date ?? null,
          end_date: body.end_date ?? null,
          project_type: "general",
        },
      });
      projectId = project.id;
      markPublicApiCommitted(res);
    } catch (error) {
      if (error instanceof ProjectCreateError) {
        const code =
          error.code === "FREE_PLAN_LIMIT"
            ? "forbidden"
            : error.code === "DUPLICATE_PROJECT_NAME" || error.code === "DUPLICATE_PROJECT_KEY"
              ? "conflict"
              : error.code === "CLIENT_NOT_FOUND"
                ? "not_found"
                : "invalid_request";
        throw new PublicApiError(error.status, code, error.message);
      }
      throw error;
    }
  }

  const created = await getProjectByIdForPublicApi(auth.teamId, user.id, projectId);
  if (!created) {
    throw new PublicApiError(500, "internal_error", "Internal server error.");
  }

  return res.status(201).json(created);
};

export const listProjectStatuses = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  const { id: projectId } = parseOrThrow(projectIdParamSchema, req.params);
  const visible = await canViewProject(user, projectId);
  if (!visible) {
    throw new PublicApiError(404, "not_found", "Project not found.");
  }

  const categoryOrder = await resolveProjectCategoryOrder(projectId);
  const result = await db.query(
    `SELECT ts.id,
            ts.name,
            COALESCE(ts.color_code, stsc.color_code) AS color_code,
            ts.category_id,
            stsc.name AS category_name,
            COALESCE(stsc.is_todo, FALSE) AS is_todo,
            COALESCE(stsc.is_doing, FALSE) AS is_doing,
            COALESCE(stsc.is_done, FALSE) AS is_done,
            ts.sort_order
       FROM task_statuses ts
       JOIN sys_task_status_categories stsc ON stsc.id = ts.category_id
      WHERE ts.project_id = $1
        AND ts.team_id = $2
      ORDER BY array_position($3::uuid[], ts.category_id), ts.sort_order, ts.id`,
    [projectId, auth.teamId, categoryOrder]
  );

  const rows = result.rows as IStatusDbRow[];
  return res.status(200).json({
    data: rows.map((row) => ({
      id: row.id,
      name: plainText(row.name),
      color: row.color_code ?? null,
      sort_order: Number(row.sort_order),
      category: {
        id: row.category_id,
        name: plainText(row.category_name),
        is_todo: Boolean(row.is_todo),
        is_doing: Boolean(row.is_doing),
        is_done: Boolean(row.is_done),
      },
    })),
  });
};
