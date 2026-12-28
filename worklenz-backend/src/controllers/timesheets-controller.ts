import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IPassportSession } from "../interfaces/passport-session";
import { ServerResponse } from "../models/server-response";
import TaskWorklogController from "./task-work-log-controller";
import { saveCells } from "../services/timesheets/cells.service";
import { getCapabilities } from "../services/timesheets/capabilities.service";
import { createEntry, deleteEntry, EntryOutcome, updateEntry } from "../services/timesheets/entries.service";
import { getMyWeek } from "../services/timesheets/my-week.service";
import { recallWeek, submitWeek } from "../services/timesheets/submit.service";
import { TimesheetApiError } from "../services/timesheets/timesheet-errors";

/** Runs a timesheet action and maps an expected refusal to its status, code and message. */
export async function respond<T>(res: IWorkLenzResponse, run: () => Promise<T>): Promise<IWorkLenzResponse> {
  try {
    return res.status(200).send(new ServerResponse(true, await run()));
  } catch (err) {
    if (err instanceof TimesheetApiError) {
      return res.status(err.status).send(new ServerResponse(false, err.toBody(), err.message));
    }
    throw err;
  }
}

export const parseVersion = (value: unknown): number | undefined | null => {
  if (value === undefined || value === null) return undefined;
  return Number.isInteger(value) && (value as number) > 0 ? (value as number) : null;
};

/** Notify each task's own team after the commit, as the task-drawer routes do. */
async function notify(changed: EntryOutcome["changed"]): Promise<void> {
  for (const { teamId, taskId } of changed) {
    await TaskWorklogController.emitTaskTimeLogUpdated(teamId, taskId);
  }
}

const entryReply = async (outcome: EntryOutcome): Promise<{ ids: string[] }> => {
  await notify(outcome.changed);
  return { ids: outcome.ids };
};

export default class TimesheetsController {
  public static async getCapabilities(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, () => getCapabilities(req.user as IPassportSession));
  }

  public static async getMyWeek(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const week = typeof req.query.week === "string" ? req.query.week : undefined;
    return respond(res, () => getMyWeek(req.user as IPassportSession, week));
  }

  public static async submit(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const version = parseVersion(req.body?.version);
    if (version === null) {
      return res.status(400).send(new ServerResponse(false, { code: "INVALID_VERSION" }, "version must be a positive whole number."));
    }
    const note = typeof req.body?.note === "string" ? req.body.note : null;
    return respond(res, () => submitWeek(req.user as IPassportSession, req.params.week, { note, version }));
  }

  public static async saveCells(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, async () => {
      const outcome = await saveCells(req.user as IPassportSession, req.params.week, req.body?.cells);
      await notify(outcome.changed);
      return { weekStart: outcome.weekStart, results: outcome.results, allSaved: outcome.results.every(r => r.ok) };
    });
  }

  public static async createEntry(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, async () => entryReply(await createEntry(req.user as IPassportSession, req.body ?? {})));
  }

  public static async updateEntry(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, async () => entryReply(await updateEntry(req.user as IPassportSession, req.params.id, req.body ?? {})));
  }

  public static async deleteEntry(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    return respond(res, async () => entryReply(await deleteEntry(req.user as IPassportSession, req.params.id)));
  }

  public static async recall(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const version = parseVersion(req.body?.version);
    if (version === null) {
      return res.status(400).send(new ServerResponse(false, { code: "INVALID_VERSION" }, "version must be a positive whole number."));
    }
    return respond(res, () => recallWeek(req.user as IPassportSession, req.params.week, { version }));
  }
}
