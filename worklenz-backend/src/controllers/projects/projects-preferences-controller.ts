import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import {ServerResponse} from "../../models/server-response";
import HandleExceptions from "../../decorators/handle-exceptions";
import db from "../../config/db";
import WorklenzControllerBase from "../worklenz-controller-base";
import {LOG_I18N_KEYS} from "../../shared/constants";
import { ActivityLoggingService } from "../../services/activity-logging.service";

/** Per-member project preferences: favourites and the pinned default view. */
export default class ProjectsPreferencesController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async toggleFavorite(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Check current favorite status and get project name
    const checkQ = `SELECT 
                      p.name, 
                      EXISTS(SELECT 1 FROM favorite_projects WHERE user_id = $1 AND project_id = $2) AS is_favorite
                    FROM projects p 
                    WHERE p.id = $2 AND p.team_id = $3`;
    const checkResult = await db.query(checkQ, [req.user?.id, req.params.id, req.user?.team_id]);
    
    if (checkResult.rows.length === 0) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const project = checkResult.rows[0];
    const wasFavorite = project.is_favorite;
    
    const q = `SELECT toggle_favorite_project($1, $2);`;
    const result = await db.query(q, [req.user?.id, req.params.id]);

    // Log the favorite/unfavorite action
    const i18nKey = wasFavorite ? LOG_I18N_KEYS.PROJECT_UNFAVORITED : LOG_I18N_KEYS.PROJECT_FAVORITED;
    await ActivityLoggingService.logProjectActivity({
      teamId: req.user?.team_id || "",
      projectId: req.params.id,
      userId: req.user?.id || "",
      i18nKey,
      projectName: project.name
    });

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async updatePinnedView(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const projectId = req.body.project_id;
    const teamMemberId = req.user?.team_member_id;

    // Build dynamic SET clause — only update fields that are provided
    const updates: string[] = [];
    const params: any[] = [];
    let paramIndex = 1;

    const VALID_GROUP_BY = ['status', 'priority', 'phase', 'assignee'];

    if (req.body.default_view) {
      updates.push(`default_view = $${paramIndex++}`);
      params.push(req.body.default_view);
    }

    if (req.body.task_list_group_by && VALID_GROUP_BY.includes(req.body.task_list_group_by)) {
      updates.push(`task_list_group_by = $${paramIndex++}`);
      params.push(req.body.task_list_group_by);
    }

    if (req.body.board_group_by && VALID_GROUP_BY.includes(req.body.board_group_by)) {
      updates.push(`board_group_by = $${paramIndex++}`);
      params.push(req.body.board_group_by);
    }

    if (updates.length === 0) {
      return res.status(200).send(new ServerResponse(true, null));
    }

    params.push(projectId, teamMemberId);
    const q = `UPDATE project_members SET ${updates.join(', ')} WHERE project_id = $${paramIndex++} AND team_member_id = $${paramIndex}`;
    await db.query(q, params);

    return res.status(200).send(new ServerResponse(true, null));
  }

}
