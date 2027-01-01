import { Response } from "express";
import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { userCanCreateProjectsFromTemplates } from "../../shared/template-create-access";
import { PublicApiError } from "../errors";
import { plainText } from "../text";

/** Task priorities are the same for every team. */
export const listPriorities = async (_req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const result = await db.query(`SELECT id, name, value FROM task_priorities ORDER BY value, id`);
  return res.status(200).json({
    data: (result.rows as { id: string; name: string; value: number }[]).map((row) => ({
      id: row.id,
      name: plainText(row.name),
      value: Number(row.value),
    })),
  });
};

/** Templates usable as `template_id`: the team's own, plus those shared with the organization. */
export const listProjectTemplates = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const auth = req.publicApiAuth;
  if (!req.user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }
  if (!userCanCreateProjectsFromTemplates(req.user)) {
    throw new PublicApiError(403, "forbidden", "You do not have permission to use project templates.");
  }

  const result = await db.query(
    `SELECT cpt.id, cpt.name
       FROM custom_project_templates cpt
      WHERE cpt.team_id = $1
         OR (cpt.scope = 'organization' AND in_organization(cpt.team_id, $1))
      ORDER BY cpt.name, cpt.id`,
    [auth.teamId]
  );
  return res.status(200).json({
    data: (result.rows as { id: string; name: string }[]).map((row) => ({
      id: row.id,
      name: plainText(row.name),
    })),
  });
};
