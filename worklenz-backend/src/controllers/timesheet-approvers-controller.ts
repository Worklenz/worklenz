import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IPassportSession } from "../interfaces/passport-session";
import { addOptionalApprover, listManagedApprovers, removeOptionalApprover } from "../services/timesheets/approvers.service";
import { respond } from "./timesheets-controller";

export default class TimesheetApproversController {
  public static async getApprovers(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const teamId = typeof req.query.teamId === "string" ? req.query.teamId : undefined;
    return respond(res, () => listManagedApprovers(req.user as IPassportSession, teamId));
  }

  public static async add(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () =>
      addOptionalApprover(req.user as IPassportSession, req.params.userId, req.body?.approverUserId)
    );
  }

  public static async remove(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () =>
      removeOptionalApprover(req.user as IPassportSession, req.params.userId, req.params.approverUserId)
    );
  }
}
