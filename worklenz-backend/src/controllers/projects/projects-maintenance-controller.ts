import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import {ServerResponse} from "../../models/server-response";
import HandleExceptions from "../../decorators/handle-exceptions";
import db from "../../config/db";
import {getColor} from "../../shared/utils";
import WorklenzControllerBase from "../worklenz-controller-base";

/** One-time data backfills for project phases. */
export default class ProjectsMaintenanceController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async updateExistPhaseColors(_req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const phases = await db.query(`SELECT id, name FROM project_phases`);

    for (const phase of phases.rows) {
      phase.color_code = getColor(phase.name);
    }

    await db.query(`SELECT update_existing_phase_colors($1)`, [JSON.stringify({ phases: phases.rows })]);
    return res.status(200).send(new ServerResponse(true, null));
  }

  @HandleExceptions()
  public static async updateExistSortOrder(_req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const phases = await db.query(`SELECT id, project_id FROM project_phases ORDER BY name`);

    const sortNumbers: Record<string, number> = {};
    for (const phase of phases.rows) {
      sortNumbers[phase.project_id] ??= 0;
      phase.sort_number = sortNumbers[phase.project_id]++;
    }

    await db.query(`SELECT update_existing_phase_sort_order($1)`, [JSON.stringify({ phases: phases.rows })]);
    return res.status(200).send(new ServerResponse(true, null));
  }
}
