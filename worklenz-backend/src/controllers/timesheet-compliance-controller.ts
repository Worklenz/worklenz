import { IPassportSession } from "../interfaces/passport-session";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { buildComplianceCsv, complianceFileName, getComplianceReport } from "../services/timesheets/compliance.service";
import { TimesheetApiError } from "../services/timesheets/timesheet-errors";
import { respond } from "./timesheets-controller";

const rangeOf = (req: IWorkLenzRequest) => ({
  from: typeof req.query.from === "string" ? req.query.from : undefined,
  to: typeof req.query.to === "string" ? req.query.to : undefined,
});

export default class TimesheetComplianceController {
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => getComplianceReport(req.user as IPassportSession, rangeOf(req)));
  }

  public static async export(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse | void> {
    try {
      const report = await getComplianceReport(req.user as IPassportSession, rangeOf(req));
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${complianceFileName(report)}"`);
      res.end(buildComplianceCsv(report));
    } catch (err) {
      if (err instanceof TimesheetApiError) {
        return res.status(err.status).send(new ServerResponse(false, err.toBody(), err.message));
      }
      throw err;
    }
  }
}
