import {IWorkLenzRequest} from "../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../interfaces/worklenz-response";

import db from "../config/db";
import {ServerResponse} from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import {WorklenzColorCodes, WorklenzColorShades} from "../shared/constants";

export default class LabelsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      WITH lbs AS (SELECT id,
                          name,
                          color_code,
                          (SELECT COUNT(*) FROM task_labels WHERE label_id = team_labels.id) AS usage,
                          EXISTS(SELECT 1
                                 FROM task_labels
                                 WHERE task_labels.label_id = team_labels.id
                                   AND EXISTS(SELECT 1
                                              FROM tasks
                                              WHERE id = task_labels.task_id
                                                AND project_id = $2)) AS used
                   FROM team_labels
                   WHERE team_id = $1
                   ORDER BY name)
      SELECT id, name, color_code, usage
      FROM lbs
      ORDER BY used DESC;
    `;
    const result = await db.query(q, [req.user?.team_id, req.query.project || null]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getByTask(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT (SELECT name FROM team_labels WHERE id = task_labels.label_id),
             (SELECT color_code FROM team_labels WHERE id = task_labels.label_id)
      FROM task_labels
      WHERE task_id = $1;
    `;
    const result = await db.query(q, [req.params.id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getByProject(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT id, name, color_code
      FROM team_labels
      WHERE team_id = $2
        AND EXISTS(SELECT 1
                   FROM tasks
                   WHERE project_id = $1
                     AND EXISTS(SELECT 1 FROM task_labels WHERE task_id = tasks.id AND label_id = team_labels.id))
      ORDER BY name;
    `;
    const result = await db.query(q, [req.params.id, req.user?.team_id]);

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
public static async create(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
  const { name, color } = req.body;

  if (!name || !name.trim())
    return res.status(400).send(new ServerResponse(false, null, "Label name is required"));

  const validColors = [
    ...Object.keys(WorklenzColorShades),
    ...Object.values(WorklenzColorShades).flat(),
  ].map(c => c.toLowerCase());

  if (!color || !validColors.includes(color.toLowerCase()))
    return res.status(400).send(new ServerResponse(false, null, "Invalid color"));

  const q = `
    INSERT INTO team_labels (name, color_code, team_id)
    VALUES ($1, $2, $3)
    RETURNING id, name, color_code;
  `;
  const result = await db.query(q, [name.trim(), color, req.user?.team_id]);
  return res.status(200).send(new ServerResponse(true, result.rows[0]));
}

  @HandleExceptions()
  public static async updateColor(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `UPDATE team_labels
               SET color_code = $3
               WHERE id = $1
                 AND team_id = $2;`;

    const validColors = [...Object.keys(WorklenzColorShades), ...Object.values(WorklenzColorShades).flat()].map(c => c.toLowerCase());
    if (!validColors.includes(req.body.color.toLowerCase()))
      return res.status(400).send(new ServerResponse(false, null));

    const result = await db.query(q, [req.params.id, req.user?.team_id, req.body.color]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async updateLabel(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const updates = [];
    const values = [req.params.id, req.user?.team_id];
    let paramIndex = 3;

    if (req.body.name) {
      updates.push(`name = $${paramIndex++}`);
      values.push(req.body.name);
    }

    if (req.body.color) {
      const validColors = [...Object.keys(WorklenzColorShades), ...Object.values(WorklenzColorShades).flat()].map(c => c.toLowerCase());
      if (!validColors.includes(req.body.color.toLowerCase()))
        return res.status(400).send(new ServerResponse(false, {}, "Invalid color"));
      updates.push(`color_code = $${paramIndex++}`);
      values.push(req.body.color);
    }

    if (updates.length === 0) {
      return res.status(400).send(new ServerResponse(false, "No valid fields to update"));
    }

    const q = `UPDATE team_labels
               SET ${updates.join(', ')}
               WHERE id = $1
                 AND team_id = $2;`;

    const result = await db.query(q, values);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async deleteById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const labelId = req.params.id;
    const teamId = req.user?.team_id;
    const forceDelete = req.query.force === 'true'; // Allow force delete to bypass usage check

    // Count usage inside the delete transaction, after locking the label row.
    // Inserting a task or template link takes a key-share lock on team_labels,
    // so no new link can appear between the count and the delete.
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');

      const checkQuery = `SELECT id, name FROM team_labels WHERE id = $1 AND team_id = $2 FOR UPDATE;`;
      const checkResult = await client.query(checkQuery, [labelId, teamId]);

      if (checkResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).send(new ServerResponse(false, null, "Label not found"));
      }

      const labelName = checkResult.rows[0].name;

      const countQuery = (table: string) => `SELECT COUNT(*) AS count FROM ${table} WHERE label_id = $1;`;
      const count = async (table: string) => {
        const result = await client.query(countQuery(table), [labelId]);
        return parseInt(result.rows[0]?.count || "0", 10);
      };

      // Tasks, project template tasks, and labels saved directly on project templates
      const usageCount = await count("task_labels");
      const ptUsageCount = await count("cpt_task_labels");
      const templateUsageCount = await count("cpt_labels");

      const taskCount = usageCount + ptUsageCount;
      const totalUsage = taskCount + templateUsageCount;
      const usageText = LabelsController.describeLabelUsage(taskCount, templateUsageCount);

      // If label is in use and not force deleting, return usage information
      if (totalUsage > 0 && !forceDelete) {
        await client.query('ROLLBACK');
        return res.status(200).send(
          new ServerResponse(
            false,
            {
              inUse: true,
              usageCount,
              ptUsageCount,
              templateUsageCount,
              totalUsage,
              labelName,
            },
            `This label is currently used by ${usageText}. Deleting it will remove the label from all of them.`
          )
        );
      }

      if (usageCount > 0) {
        await client.query('DELETE FROM task_labels WHERE label_id = $1', [labelId]);
      }

      if (ptUsageCount > 0) {
        await client.query('DELETE FROM cpt_task_labels WHERE label_id = $1', [labelId]);
      }

      if (templateUsageCount > 0) {
        await client.query('DELETE FROM cpt_labels WHERE label_id = $1', [labelId]);
      }

      // Now delete the label itself
      const deleteQuery = `DELETE FROM team_labels WHERE id = $1 AND team_id = $2;`;
      const result = await client.query(deleteQuery, [labelId, teamId]);

      if (result.rowCount === 0) {
        await client.query('ROLLBACK');
        return res.status(404).send(new ServerResponse(false, null, "Label not found"));
      }

      await client.query('COMMIT');

      return res.status(200).send(
        new ServerResponse(
          true,
          { deletedCount: totalUsage },
          totalUsage > 0
            ? `Label deleted successfully. Removed from ${usageText}.`
            : "Label deleted successfully"
        )
      );
    } catch (error) {
      await client.query('ROLLBACK').catch(() => void 0);
      throw error;
    } finally {
      client.release();
    }
  }

  /** "2 tasks", "1 template" or "2 tasks and 1 template". */
  private static describeLabelUsage(taskCount: number, templateCount: number): string {
    const parts: string[] = [];
    if (taskCount > 0) parts.push(`${taskCount} task${taskCount > 1 ? "s" : ""}`);
    if (templateCount > 0) parts.push(`${templateCount} template${templateCount > 1 ? "s" : ""}`);
    return parts.join(" and ");
  }
}
