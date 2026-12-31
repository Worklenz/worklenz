import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import HandleExceptions from "../decorators/handle-exceptions";
import WorklenzControllerBase from "./worklenz-controller-base";
import {
  ROADMAP_SAVED_VIEWS_PER_PROJECT_LIMIT,
  SAVED_VIEWS_PER_PROJECT_LIMIT,
  validateRoadmapSavedViewConfig,
  validateSavedViewBaseView,
  validateSavedViewConfig,
  validateSavedViewName,
} from "../shared/project-saved-views";
import { getProjectAccessForRequest } from "../shared/project-access";
import { canUseFeatureInProject, upgradeMessage } from "../shared/entitlements/gates";
import { canManageSharedRoadmapLayout, emitRoadmapLayoutChanged } from "../shared/roadmap-layouts";
import { normalizeTeamRoleName, TEAM_ROLE_NAMES } from "../shared/team-permissions";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT_COLUMNS = `
  sv.id,
  sv.project_id,
  sv.name,
  sv.base_view,
  sv.config,
  sv.sort_order,
  sv.visibility,
  (sv.previous_config IS NOT NULL) AS can_undo,
  sv.created_by,
  (SELECT name FROM users WHERE id = sv.created_by) AS created_by_name,
  sv.created_at,
  sv.updated_at
`;

const ROADMAP_MANAGE_FORBIDDEN =
  "Only team owners, admins and project managers can change shared Roadmap tabs";
const ROADMAP_PERSONAL_FORBIDDEN = "Only the creator can change a personal Roadmap tab";

interface ISavedViewRow {
  id: string;
  base_view: string;
  visibility: string;
  created_by: string | null;
  has_previous_config: boolean;
}

const roadmapPlanAllows = (req: IWorkLenzRequest): Promise<boolean> =>
  canUseFeatureInProject(req, "roadmap_layout");

/** Plan gate for roadmap views. Returns true (and has responded) when the plan does not allow it. */
function roadmapPlanBlocked(res: IWorkLenzResponse, planAllows: boolean): boolean {
  if (planAllows) return false;
  res.status(403).send(new ServerResponse(false, null, upgradeMessage("roadmap_layout")));
  return true;
}

/**
 * Who may act on an existing roadmap view. Personal tabs: only the creator, for every action (admins
 * included). Shared tabs: owner, admin or project manager. A personal tab of someone else is
 * reported as not found, so its existence is not revealed.
 */
async function authorizeRoadmapViewAction(
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  projectId: string,
  view: ISavedViewRow
): Promise<boolean> {
  if (view.visibility === "personal") {
    if (view.created_by !== req.user?.id) {
      res.status(404).send(new ServerResponse(false, null, "Saved view not found"));
      return false;
    }
    const access = await getProjectAccessForRequest(req, projectId);
    if (access.isGuest) {
      res.status(403).send(new ServerResponse(false, null, ROADMAP_PERSONAL_FORBIDDEN));
      return false;
    }
    return true;
  }
  const access = await getProjectAccessForRequest(req, projectId);
  if (!canManageSharedRoadmapLayout(access)) {
    res.status(403).send(new ServerResponse(false, null, ROADMAP_MANAGE_FORBIDDEN));
    return false;
  }
  return true;
}

/**
 * Run before db.connect(). Both answers come from the pool, so asking for them while holding a
 * transaction client could leave every connection waiting for another one.
 */
async function loadRoadmapGate(req: IWorkLenzRequest, projectId: string): Promise<boolean> {
  const planAllows = await roadmapPlanAllows(req);
  await getProjectAccessForRequest(req, projectId); // cached on req for authorizeRoadmapViewAction
  return planAllows;
}

/**
 * A personal tab may only be created by someone who still belongs to the project. The share locks
 * make this wait for, or block, a concurrent removal. Removal deletes the membership row first and
 * the personal tabs afterwards, so a tab created before it commits is cleaned up with the rest.
 */
async function lockPersonalTabOwner(
  client: { query: (q: string, p?: unknown[]) => Promise<any> },
  projectId: string,
  userId: string | undefined
): Promise<boolean> {
  const member = await client.query(
    `SELECT tm.id, r.name AS team_role
     FROM team_members tm
     JOIN projects p ON p.team_id = tm.team_id
     JOIN roles r ON r.id = tm.role_id
     WHERE p.id = $1 AND tm.user_id = $2 AND tm.active IS TRUE
     FOR SHARE OF tm`,
    [projectId, userId]
  );
  const row = member.rows[0];
  if (!row) return false;

  const projectMember = await client.query(
    `SELECT id FROM project_members WHERE project_id = $1 AND team_member_id = $2 FOR SHARE`,
    [projectId, row.id]
  );
  if (projectMember.rows.length) return true;

  // Owners, admins and team leads reach every project without a project_members row.
  const role = normalizeTeamRoleName(row.team_role);
  return role !== TEAM_ROLE_NAMES.MEMBER;
}

/** Locks the project row, then loads the view. Caller owns the transaction. */
async function lockAndLoadView(
  client: { query: (q: string, p?: unknown[]) => Promise<any> },
  projectId: string,
  viewId: string
): Promise<ISavedViewRow | null> {
  await client.query(`SELECT id FROM projects WHERE id = $1 FOR UPDATE`, [projectId]);
  const result = await client.query(
    `SELECT id, base_view, visibility, created_by, (previous_config IS NOT NULL) AS has_previous_config
     FROM project_saved_views
     WHERE id = $1 AND project_id = $2
     FOR UPDATE`,
    [viewId, projectId]
  );
  return result.rows[0] ?? null;
}

/** Names are unique, case-insensitively, among the roadmap tabs the caller can see. */
async function roadmapNameTaken(
  client: { query: (q: string, p?: unknown[]) => Promise<any> },
  projectId: string,
  userId: string | undefined,
  name: string,
  excludeViewId?: string
): Promise<boolean> {
  const result = await client.query(
    `SELECT 1
     FROM project_saved_views
     WHERE project_id = $1
       AND base_view = 'roadmap'
       AND (visibility = 'shared' OR created_by = $2)
       AND LOWER(name) = LOWER($3)
       AND ($4::UUID IS NULL OR id <> $4::UUID)
     LIMIT 1`,
    [projectId, userId, name, excludeViewId ?? null]
  );
  return !!result.rowCount;
}

const notFound = (res: IWorkLenzResponse) =>
  res.status(404).send(new ServerResponse(false, null, "Saved view not found"));

export default class ProjectSavedViewsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async list(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;

    // Shared tabs plus the caller's own personal tabs. Roadmap tabs are hidden on plans without the
    // roadmap_layout feature; tasks-list views are never gated.
    const q = `
      SELECT ${SELECT_COLUMNS}
      FROM project_saved_views sv
      WHERE sv.project_id = $1
        AND (sv.visibility = 'shared' OR sv.created_by = $2)
        AND ($3::BOOLEAN OR sv.base_view <> 'roadmap')
      ORDER BY sv.sort_order, sv.created_at
    `;
    const result = await db.query(q, [
      projectId,
      req.user?.id,
      await roadmapPlanAllows(req),
    ]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async create(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;

    const name = validateSavedViewName(req.body?.name);
    if (!name.ok) return res.status(400).send(new ServerResponse(false, null, name.error));

    const baseView = validateSavedViewBaseView(req.body?.base_view);
    if (!baseView.ok) return res.status(400).send(new ServerResponse(false, null, baseView.error));

    const isRoadmap = baseView.value === "roadmap";
    const config = isRoadmap
      ? validateRoadmapSavedViewConfig(req.body?.config)
      : validateSavedViewConfig(req.body?.config);
    if (!config.ok) return res.status(400).send(new ServerResponse(false, null, config.error));

    let visibility = "shared";
    if (req.body?.visibility !== undefined && req.body.visibility !== null) {
      if (req.body.visibility !== "shared" && req.body.visibility !== "personal") {
        return res.status(400).send(new ServerResponse(false, null, "visibility is invalid"));
      }
      visibility = req.body.visibility;
    }
    if (!isRoadmap && visibility !== "shared") {
      return res
        .status(400)
        .send(new ServerResponse(false, null, "Only Roadmap tabs can be personal"));
    }

    if (isRoadmap) {
      if (roadmapPlanBlocked(res, await roadmapPlanAllows(req))) return res;
      const access = await getProjectAccessForRequest(req, projectId);
      if (access.isGuest) {
        return res.status(403).send(new ServerResponse(false, null, ROADMAP_PERSONAL_FORBIDDEN));
      }
      if (visibility === "shared" && !canManageSharedRoadmapLayout(access)) {
        return res.status(403).send(new ServerResponse(false, null, ROADMAP_MANAGE_FORBIDDEN));
      }
    }

    // Count + insert under a project-row lock so concurrent creates cannot both pass the limit
    // check or allocate the same sort_order under READ COMMITTED.
    const client = await db.connect();
    try {
      await client.query("BEGIN");

      // Membership before the project row, the same order a removal takes them.
      if (visibility === "personal" && !(await lockPersonalTabOwner(client, projectId, req.user?.id))) {
        await client.query("ROLLBACK");
        return res
          .status(403)
          .send(new ServerResponse(false, null, "You are no longer a member of this project"));
      }

      const project = await client.query(`SELECT id FROM projects WHERE id = $1 FOR UPDATE`, [
        projectId,
      ]);
      if (!project.rowCount) {
        await client.query("ROLLBACK");
        return res.status(404).send(new ServerResponse(false, null, "Project not found"));
      }

      const existing = await client.query(
        `SELECT COUNT(*) FILTER (WHERE base_view <> 'roadmap')::INT AS total,
                COUNT(*) FILTER (WHERE base_view = 'roadmap')::INT AS roadmap_total,
                COALESCE(MAX(sort_order), -1)::INT AS max_order
         FROM project_saved_views
         WHERE project_id = $1`,
        [projectId]
      );
      const total = existing.rows[0]?.total ?? 0;
      const roadmapTotal = existing.rows[0]?.roadmap_total ?? 0;
      const maxOrder = existing.rows[0]?.max_order ?? -1;

      if (isRoadmap) {
        // Shared and personal tabs count together; the 50-view limit below is for tasks-list only.
        if (roadmapTotal >= ROADMAP_SAVED_VIEWS_PER_PROJECT_LIMIT) {
          await client.query("ROLLBACK");
          return res
            .status(400)
            .send(
              new ServerResponse(
                false,
                null,
                `A project can have up to ${ROADMAP_SAVED_VIEWS_PER_PROJECT_LIMIT} Roadmap tabs. Delete one to add another.`
              )
            );
        }
        if (await roadmapNameTaken(client, projectId, req.user?.id, name.value)) {
          await client.query("ROLLBACK");
          return res
            .status(400)
            .send(new ServerResponse(false, null, "A Roadmap tab with this name already exists"));
        }
      } else if (total >= SAVED_VIEWS_PER_PROJECT_LIMIT) {
        await client.query("ROLLBACK");
        return res
          .status(400)
          .send(
            new ServerResponse(
              false,
              null,
              `A project can have up to ${SAVED_VIEWS_PER_PROJECT_LIMIT} saved views`
            )
          );
      }

      const result = await client.query(
        `WITH inserted AS (
           INSERT INTO project_saved_views (project_id, created_by, name, base_view, config, sort_order, visibility)
           VALUES ($1, $2, $3, $4, $5::JSONB, $6, $7)
           RETURNING *
         )
         SELECT ${SELECT_COLUMNS}
         FROM inserted sv`,
        [
          projectId,
          req.user?.id,
          name.value,
          baseView.value,
          JSON.stringify(config.value),
          maxOrder + 1,
          visibility,
        ]
      );

      await client.query("COMMIT");
      if (isRoadmap && visibility === "shared") {
        emitRoadmapLayoutChanged({
          project_id: projectId,
          kind: "view",
          action: "saved",
          view_id: result.rows[0].id,
        });
      }
      return res.status(200).send(new ServerResponse(true, result.rows[0]));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => void 0);
      throw error;
    } finally {
      client.release();
    }
  }

  @HandleExceptions()
  public static async update(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId, viewId } = req.params;
    if (!UUID_PATTERN.test(viewId)) return notFound(res);

    const hasName = req.body?.name !== undefined;
    const hasConfig = req.body?.config !== undefined;
    if (!hasName && !hasConfig) {
      return res.status(400).send(new ServerResponse(false, null, "Nothing to update"));
    }

    let name: string | undefined;
    if (hasName) {
      const validated = validateSavedViewName(req.body.name);
      if (!validated.ok) return res.status(400).send(new ServerResponse(false, null, validated.error));
      name = validated.value;
    }

    const planAllows = await loadRoadmapGate(req, projectId);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const view = await lockAndLoadView(client, projectId, viewId);
      if (!view) {
        await client.query("ROLLBACK");
        return notFound(res);
      }
      const isRoadmap = view.base_view === "roadmap";

      // Validate the config against this view's own type, not the one the client claims.
      const config = hasConfig
        ? isRoadmap
          ? validateRoadmapSavedViewConfig(req.body.config)
          : validateSavedViewConfig(req.body.config)
        : undefined;
      if (config && !config.ok) {
        await client.query("ROLLBACK");
        return res.status(400).send(new ServerResponse(false, null, config.error));
      }

      if (isRoadmap) {
        if (roadmapPlanBlocked(res, planAllows) || !(await authorizeRoadmapViewAction(req, res, projectId, view))) {
          await client.query("ROLLBACK");
          return res;
        }
        if (name !== undefined && (await roadmapNameTaken(client, projectId, req.user?.id, name, viewId))) {
          await client.query("ROLLBACK");
          return res
            .status(400)
            .send(new ServerResponse(false, null, "A Roadmap tab with this name already exists"));
        }
      }

      const updates: string[] = [];
      const params: unknown[] = [];
      if (name !== undefined) {
        params.push(name);
        updates.push(`name = $${params.length}`);
      }
      if (config?.ok) {
        params.push(JSON.stringify(config.value));
        // Roadmap tabs keep one level of undo: the config being replaced. SET expressions read the
        // old row, so previous_config = config captures it before config is overwritten.
        if (isRoadmap) updates.push(`previous_config = config`);
        updates.push(`config = $${params.length}::JSONB`);
      }

      params.push(viewId, projectId);
      const result = await client.query(
        `WITH updated AS (
           UPDATE project_saved_views
           SET ${updates.join(", ")}, updated_at = CURRENT_TIMESTAMP
           WHERE id = $${params.length - 1} AND project_id = $${params.length}
           RETURNING *
         )
         SELECT ${SELECT_COLUMNS}
         FROM updated sv`,
        params
      );
      await client.query("COMMIT");

      if (isRoadmap && view.visibility === "shared") {
        emitRoadmapLayoutChanged({
          project_id: projectId,
          kind: "view",
          action: config?.ok ? "saved" : "renamed",
          view_id: viewId,
        });
      }
      return res.status(200).send(new ServerResponse(true, result.rows[0]));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => void 0);
      throw error;
    } finally {
      client.release();
    }
  }

  @HandleExceptions()
  public static async undo(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId, viewId } = req.params;
    if (!UUID_PATTERN.test(viewId)) return notFound(res);

    const planAllows = await loadRoadmapGate(req, projectId);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const view = await lockAndLoadView(client, projectId, viewId);
      if (!view) {
        await client.query("ROLLBACK");
        return notFound(res);
      }
      if (view.base_view !== "roadmap") {
        await client.query("ROLLBACK");
        return res
          .status(400)
          .send(new ServerResponse(false, null, "Undo is only available for Roadmap tabs"));
      }
      if (roadmapPlanBlocked(res, planAllows) || !(await authorizeRoadmapViewAction(req, res, projectId, view))) {
        await client.query("ROLLBACK");
        return res;
      }
      if (!view.has_previous_config) {
        await client.query("ROLLBACK");
        return res.status(409).send(new ServerResponse(false, null, "Nothing to undo"));
      }

      const result = await client.query(
        `WITH updated AS (
           UPDATE project_saved_views
           SET config = previous_config, previous_config = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 AND project_id = $2
           RETURNING *
         )
         SELECT ${SELECT_COLUMNS}
         FROM updated sv`,
        [viewId, projectId]
      );
      await client.query("COMMIT");

      if (view.visibility === "shared") {
        emitRoadmapLayoutChanged({ project_id: projectId, kind: "view", action: "undone", view_id: viewId });
      }
      return res.status(200).send(new ServerResponse(true, result.rows[0]));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => void 0);
      throw error;
    } finally {
      client.release();
    }
  }

  @HandleExceptions()
  public static async remove(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId, viewId } = req.params;
    if (!UUID_PATTERN.test(viewId)) return notFound(res);

    const planAllows = await loadRoadmapGate(req, projectId);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const view = await lockAndLoadView(client, projectId, viewId);
      if (!view) {
        await client.query("ROLLBACK");
        return notFound(res);
      }
      if (view.base_view === "roadmap") {
        if (roadmapPlanBlocked(res, planAllows) || !(await authorizeRoadmapViewAction(req, res, projectId, view))) {
          await client.query("ROLLBACK");
          return res;
        }
      }
      await client.query(`DELETE FROM project_saved_views WHERE id = $1 AND project_id = $2`, [
        viewId,
        projectId,
      ]);
      await client.query("COMMIT");

      if (view.base_view === "roadmap" && view.visibility === "shared") {
        emitRoadmapLayoutChanged({ project_id: projectId, kind: "view", action: "deleted", view_id: viewId });
      }
      return res.status(200).send(new ServerResponse(true, null));
    } catch (error) {
      await client.query("ROLLBACK").catch(() => void 0);
      throw error;
    } finally {
      client.release();
    }
  }
}
