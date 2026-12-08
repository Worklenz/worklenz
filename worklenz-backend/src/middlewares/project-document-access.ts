import { NextFunction } from "express";

import db from "../config/db";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { canUseTeamDocs } from "../services/project-documents/document-scope";
import { isValidUuid } from "../shared/validation-helpers";

/**
 * The looked-up project replaces any project id the caller sent, so later checks and
 * helpers that read `current_project_id` cannot be pointed at another project.
 */
const assignProjectId = (req: IWorkLenzRequest, projectId: string) => {
  req.query.project_id = projectId;
  req.query.current_project_id = projectId;
};

export const attachTaskProject = async (
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: NextFunction
) => {
  const taskId = req.params.taskId;
  if (!taskId || !isValidUuid(taskId)) {
    return res.status(400).send(new ServerResponse(false, null, "Invalid task id"));
  }

  const result = await db.query(`SELECT project_id FROM tasks WHERE id = $1`, [taskId]);
  const projectId = result.rows[0]?.project_id as string | undefined;
  if (!projectId) {
    return res.status(404).send(new ServerResponse(false, null, "Task not found"));
  }

  assignProjectId(req, projectId);
  return next();
};

const rejectTeamDocs = (req: IWorkLenzRequest, res: IWorkLenzResponse) => {
  if (!req.user?.id || !req.user.team_id) {
    return res.status(401).send(new ServerResponse(false, null, "Unauthorized"));
  }
  if (!canUseTeamDocs(req.user)) {
    return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
  }
  return null;
};

/** Routes for pages without a project. The team always comes from the session. */
export const requireTeamDocs = (req: IWorkLenzRequest, res: IWorkLenzResponse, next: NextFunction) => {
  const rejected = rejectTeamDocs(req, res);
  if (rejected) return rejected;
  req.standaloneDocs = true;
  return next();
};

/**
 * Looks up a page. A project page gets its project id attached so the project access
 * checks can run; a page without a project is limited to its own team.
 */
export const attachDocumentScope = async (
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  next: NextFunction
) => {
  const documentId = req.params.id;
  if (!documentId || !isValidUuid(documentId)) {
    return res.status(400).send(new ServerResponse(false, null, "Invalid document id"));
  }

  try {
    const result = await db.query(
      `SELECT project_id, team_id
       FROM project_documents
       WHERE id = $1 AND deleted_at IS NULL`,
      [documentId]
    );
    const row = result.rows[0] as { project_id: string | null; team_id: string } | undefined;
    if (!row) {
      return res.status(404).send(new ServerResponse(false, null, "Document not found"));
    }
    if (row.project_id) {
      req.standaloneDocs = false;
      assignProjectId(req, row.project_id);
      return next();
    }
    const rejected = rejectTeamDocs(req, res);
    if (rejected) return rejected;
    if (row.team_id !== req.user?.team_id) {
      return res.status(404).send(new ServerResponse(false, null, "Document not found"));
    }
    req.standaloneDocs = true;
    return next();
  } catch (error) {
    return next(error);
  }
};
