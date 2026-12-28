import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IPassportSession } from "../interfaces/passport-session";
import {
  getSettings,
  listMemberSettings,
  updateMemberSettings,
  updateSettings,
} from "../services/timesheets/settings-admin.service";
import { respond } from "./timesheets-controller";

export default class TimesheetSettingsController {
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => getSettings(req.user as IPassportSession));
  }

  public static async update(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => updateSettings(req.user as IPassportSession, req.body));
  }

  public static async getMembers(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => listMemberSettings(req.user as IPassportSession, req.query));
  }

  public static async updateMember(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => updateMemberSettings(req.user as IPassportSession, req.body ?? {}));
  }
}
