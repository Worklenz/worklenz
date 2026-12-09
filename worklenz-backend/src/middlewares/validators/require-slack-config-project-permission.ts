import { NextFunction } from "express";

import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../../interfaces/worklenz-response";
import { ServerResponse } from "../../models/server-response";
import { getProjectAccessForRequest } from "../../shared/project-access";

const DENIED = "You need project settings access to manage its Slack channels";

/**
 * Slack channel configs belong to a project. Changing one needs the same
 * project settings permission as the rest of the project's integrations.
 * The project comes from `body.projectId` on create, otherwise from the config.
 */
export const requireSlackConfigProjectSettings = async (
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: NextFunction
): Promise<IWorkLenzResponse | void> => {
  try {
    let projectId: string | null = null;
    const { configId } = req.params;
    if (configId) {
      const result = await db.query(
        "SELECT project_id FROM slack_channel_configs WHERE id = $1",
        [configId]
      );
      projectId = result.rows[0]?.project_id ?? null;
      if (!projectId) {
        return res.status(404).send(new ServerResponse(false, null, "Channel configuration not found"));
      }
    } else if (typeof req.body?.projectId === "string" && req.body.projectId.trim()) {
      projectId = req.body.projectId.trim();
    }

    if (!projectId) {
      return res.status(400).send(new ServerResponse(false, null, "Project id is required"));
    }

    const access = await getProjectAccessForRequest(req, projectId);
    if (!access.permissions.settings) {
      return res.status(403).send(new ServerResponse(false, null, DENIED));
    }
    return next();
  } catch (error) {
    return next(error);
  }
};

export default requireSlackConfigProjectSettings;
