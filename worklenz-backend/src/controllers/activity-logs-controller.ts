import moment from "moment";
import {IWorkLenzRequest} from "../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../interfaces/worklenz-response";

import db from "../config/db";

import {ServerResponse} from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import {formatDuration, formatLogText, getColor} from "../shared/utils";
import {resolveAuthorizedMoveLocation} from "../shared/activity-log-move-location";

export default class ActivitylogsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const {id} = req.params;
    const q = `SELECT get_activity_logs_by_task($1) AS activity_logs;`;
    const result = await db.query(q, [id]);
    const [data] = result.rows;

    // Extra metadata lives in next_string (GitHub automation source, time-log moves, etc.).
    const sources = await db.query(
      `SELECT created_at, attribute_type, old_value, new_value, next_string
       FROM task_activity_logs
       WHERE task_id = $1
         AND next_string IS NOT NULL
         AND attribute_type IN ('status', 'time_log')
       ORDER BY created_at ASC`,
      [id],
    );
    const sourcesByKey = new Map<string, string[]>();
    const makeSourceKey = (
      attributeType: string,
      createdAt: string | Date,
      oldValue: unknown,
      newValue: unknown,
    ) =>
      `${attributeType}:${new Date(createdAt).getTime()}:${oldValue ?? ""}:${newValue ?? ""}`;

    for (const r of sources.rows) {
      const key = makeSourceKey(r.attribute_type, r.created_at, r.old_value, r.new_value);
      const list = sourcesByKey.get(key) ?? [];
      list.push(r.next_string);
      sourcesByKey.set(key, list);
    }

    const formatTimeLogValue = (value: unknown) => {
      if (value == null || value === "") return null;
      const asString = String(value);
      // Duration seconds stay numeric; move labels are resolved separately.
      if (/^\d+(\.\d+)?$/.test(asString.trim())) {
        return formatDuration(moment.duration(Number(asString), "seconds"));
      }
      return asString;
    };

    for (const log of data.activity_logs.logs) {
      if (log.attribute_type === "status" || log.attribute_type === "time_log") {
        const sourceKey = makeSourceKey(
          log.attribute_type,
          log.created_at,
          log.previous,
          log.current,
        );
        log.source = sourcesByKey.get(sourceKey)?.shift() ?? null;
      }
      if (log.attribute_type === "estimation") {
        log.previous = formatDuration(moment.duration(log.previous, "minutes"));
        log.current = formatDuration(moment.duration(log.current, "minutes"));
      }
      if (log.attribute_type === "time_log") {
        if (log.source === "moved_to") {
          log.previous = formatTimeLogValue(log.previous);
          log.current = await resolveAuthorizedMoveLocation(log.current, req.user?.id, req.user);
        } else if (log.source === "moved_from") {
          log.previous = await resolveAuthorizedMoveLocation(log.previous, req.user?.id, req.user);
          log.current = formatTimeLogValue(log.current);
        } else {
          log.previous = formatTimeLogValue(log.previous);
          log.current = formatTimeLogValue(log.current);
        }
      }
      if (log.assigned_user) log.assigned_user.color_code = getColor(log.assigned_user.name);
      log.done_by.color_code = getColor(log.done_by.name);
      log.log_text = await formatLogText(log);
      log.attribute_type = log.attribute_type?.replace(/_/g, " ");
    }
    data.activity_logs.color_code = getColor(data.activity_logs.name);

    return res.status(200).send(new ServerResponse(true, data.activity_logs));
  }
}
