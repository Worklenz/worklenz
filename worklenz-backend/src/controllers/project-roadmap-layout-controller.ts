import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import HandleExceptions from "../decorators/handle-exceptions";
import WorklenzControllerBase from "./worklenz-controller-base";
import { getProjectAccessForRequest } from "../shared/project-access";
import { ROADMAP_TASK_COLORS } from "../shared/project-saved-views";
import { canManageSharedRoadmapLayout, emitRoadmapLayoutChanged } from "../shared/roadmap-layouts";

const FORBIDDEN_MESSAGE =
  "Only team owners, admins and project managers can change the Roadmap layout";

/** The built-in Roadmap tab's saved layout (#2610). One row per project, created on first save. */
export default class ProjectRoadmapLayoutController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async get(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const result = await db.query(
      `SELECT task_color, (previous_task_color IS NOT NULL) AS can_undo
       FROM project_roadmap_layouts
       WHERE project_id = $1`,
      [projectId]
    );
    const row = result.rows[0];
    return res
      .status(200)
      .send(
        new ServerResponse(true, { task_color: row?.task_color ?? "default", can_undo: !!row?.can_undo })
      );
  }

  @HandleExceptions()
  public static async save(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const access = await getProjectAccessForRequest(req, projectId);
    if (!canManageSharedRoadmapLayout(access)) {
      return res.status(403).send(new ServerResponse(false, null, FORBIDDEN_MESSAGE));
    }

    const taskColor = req.body?.task_color;
    if (typeof taskColor !== "string" || !(ROADMAP_TASK_COLORS as readonly string[]).includes(taskColor)) {
      return res.status(400).send(new ServerResponse(false, null, "task_color is invalid"));
    }

    // First save: the "current" layout was the implicit 'default', so that is what undo restores.
    // Later saves: ON CONFLICT's SET reads the old row, so previous = the value being replaced.
    const result = await db.query(
      `INSERT INTO project_roadmap_layouts (project_id, task_color, previous_task_color, updated_by)
       VALUES ($1, $2, 'default', $3)
       ON CONFLICT (project_id) DO UPDATE
         SET previous_task_color = project_roadmap_layouts.task_color,
             task_color = EXCLUDED.task_color,
             updated_by = EXCLUDED.updated_by,
             updated_at = CURRENT_TIMESTAMP
       RETURNING task_color, (previous_task_color IS NOT NULL) AS can_undo`,
      [projectId, taskColor, req.user?.id]
    );

    emitRoadmapLayoutChanged({ project_id: projectId, kind: "layout", action: "saved" });
    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }

  @HandleExceptions()
  public static async undo(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse
  ): Promise<IWorkLenzResponse> {
    const { projectId } = req.params;
    const access = await getProjectAccessForRequest(req, projectId);
    if (!canManageSharedRoadmapLayout(access)) {
      return res.status(403).send(new ServerResponse(false, null, FORBIDDEN_MESSAGE));
    }

    // Both SET expressions read the old row, so this is a swap-and-clear in one atomic statement.
    const result = await db.query(
      `UPDATE project_roadmap_layouts
       SET task_color = previous_task_color,
           previous_task_color = NULL,
           updated_by = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE project_id = $1 AND previous_task_color IS NOT NULL
       RETURNING task_color, FALSE AS can_undo`,
      [projectId, req.user?.id]
    );
    if (!result.rowCount) {
      return res.status(409).send(new ServerResponse(false, null, "Nothing to undo"));
    }

    emitRoadmapLayoutChanged({ project_id: projectId, kind: "layout", action: "undone" });
    return res.status(200).send(new ServerResponse(true, result.rows[0]));
  }
}
