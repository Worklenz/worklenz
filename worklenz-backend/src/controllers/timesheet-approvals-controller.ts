import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IPassportSession } from "../interfaces/passport-session";
import { ServerResponse } from "../models/server-response";
import { getApprovalDetail, getApprovalQueue, getPendingCount } from "../services/timesheets/approvals-queue.service";
import { approveTimesheet, bulkApprove, rejectTimesheet, remindMembers, reopenTimesheet } from "../services/timesheets/approvals.service";
import { parseVersion, respond } from "./timesheets-controller";

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const seconds = (value: unknown): number | undefined => (Number.isInteger(value) ? (value as number) : undefined);

/** A malformed version is 400 here; a missing one is 400 VERSION_REQUIRED from the service. */
async function withVersion<T>(
  req: IWorkLenzRequest,
  res: IWorkLenzResponse,
  run: (version: number | undefined) => Promise<T>
): Promise<IWorkLenzResponse> {
  const version = parseVersion(req.body?.version);
  if (version === null) {
    return res.status(400).send(new ServerResponse(false, { code: "INVALID_VERSION" }, "version must be a positive whole number."));
  }
  return respond(res, () => run(version));
}

export default class TimesheetApprovalsController {
  public static async getQueue(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { week, status, teamId } = req.query;
    return respond(res, () =>
      getApprovalQueue(req.user as IPassportSession, { week: text(week), status: text(status), teamId: text(teamId) })
    );
  }

  public static async getPendingCount(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => getPendingCount(req.user as IPassportSession));
  }

  public static async getDetail(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => getApprovalDetail(req.user as IPassportSession, req.params.id));
  }

  public static async approve(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return withVersion(req, res, version =>
      approveTimesheet(req.user as IPassportSession, req.params.id, {
        version,
        requiredSeconds: seconds(req.body?.requiredSeconds),
        reportedSeconds: seconds(req.body?.reportedSeconds),
        confirmShort: req.body?.confirmShort === true,
      })
    );
  }

  public static async reject(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return withVersion(req, res, version =>
      rejectTimesheet(req.user as IPassportSession, req.params.id, { version, reason: req.body?.reason })
    );
  }

  public static async reopen(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return withVersion(req, res, version =>
      reopenTimesheet(req.user as IPassportSession, req.params.id, { version, reason: req.body?.reason })
    );
  }

  public static async bulkApprove(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => bulkApprove(req.user as IPassportSession, req.body ?? {}));
  }

  public static async remind(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => remindMembers(req.user as IPassportSession, req.body ?? {}));
  }
}
