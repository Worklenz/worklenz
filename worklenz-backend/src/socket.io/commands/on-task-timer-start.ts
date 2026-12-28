import moment from "moment";
import momentTime from "moment-timezone";
import {Server, Socket} from "socket.io";
import db from "../../config/db";
import {SocketEvents} from "../events";

import {getLoggedInUserIdFromSocket, log_error, notifyProjectUpdates} from "../util";
import {createWeekGuard, timesheetsOnColumn, TimesheetLockedError} from "../../services/timesheets/write-guard.service";

export async function on_task_timer_start(_io: Server, socket: Socket, data?: string) {
  try {
    const body = JSON.parse(data as string);
    const userId = getLoggedInUserIdFromSocket(socket);

    if (!userId) {
      socket.emit(SocketEvents.TASK_TIMER_START.toString(), null);
      return;
    }

    if (!body?.task_id) {
      socket.emit(SocketEvents.TASK_TIMER_START.toString(), null);
      return;
    }

    // Check if task's project has a start date in the future
    const projectCheck = await db.query(
      `SELECT p.start_date, p.team_id, ${timesheetsOnColumn("p.team_id")},
              COALESCE((SELECT tz.name FROM timezones tz WHERE tz.id = u.timezone_id), 'UTC') AS timezone
       FROM tasks t
       INNER JOIN projects p ON p.id = t.project_id
       LEFT JOIN users u ON u.id = $2
       WHERE t.id = $1::uuid
       LIMIT 1;`,
      [body.task_id, userId]
    );
    const projectRow = projectCheck.rows[0];
    if (projectRow?.start_date) {
      const timezone = projectRow.timezone || "UTC";
      const projectStartDay = momentTime.tz(projectRow.start_date, timezone).startOf("day");
      const today = momentTime.tz(timezone).startOf("day");
      if (today.isBefore(projectStartDay)) {
        const errorMsg = `Time cannot be logged before the project start date (${projectStartDay.format("MMM DD, YYYY")}).`;
        // Project has not started yet — timer cannot run
        socket.emit(SocketEvents.TASK_TIMER_STOP.toString(), {
          id: body.task_id,
          task_id: body.task_id,
          parent_task: body.parent_task,
        });
        socket.emit("timer-error", {
          id: body.task_id,
          task_id: body.task_id,
          error: errorMsg,
          message: errorMsg,
        });
        return;
      }
    }

    // Timesheet week lock: a timer cannot start while the current week is Submitted or locked.
    // Does nothing (and runs one lookup) when approvals are off for the org.
    try {
      const weekGuard = await createWeekGuard(db, projectRow?.team_id, {known: projectRow?.timesheets_on === true});
      await weekGuard.assertEditable(userId, [new Date()]);
    } catch (lockError) {
      if (!(lockError instanceof TimesheetLockedError)) throw lockError;
      // Same reply shape as the project start-date refusal: the client rolls the timer back and shows the message.
      socket.emit(SocketEvents.TASK_TIMER_STOP.toString(), {
        id: body.task_id,
        task_id: body.task_id,
        parent_task: body.parent_task,
      });
      socket.emit("timer-error", {
        id: body.task_id,
        task_id: body.task_id,
        code: lockError.code,
        status: lockError.statusCode,
        weekStart: lockError.weekStart,
        timesheetStatus: lockError.timesheetStatus,
        openable: lockError.details?.openable,
        error: lockError.message,
        message: lockError.message,
      });
      return;
    }

    const q = `
    INSERT INTO task_timers (task_id, user_id, start_time)
    VALUES ($1, $2, CURRENT_TIMESTAMP)
    ON CONFLICT ON CONSTRAINT task_timers_pk DO UPDATE SET start_time = CURRENT_TIMESTAMP
    RETURNING start_time;
    `;

    const result = await db.query(q, [body.task_id, userId]);
    const [d] = result.rows;
    socket.emit(SocketEvents.TASK_TIMER_START.toString(), {
      id: body.task_id,
      timer_start_time: moment(d.start_time).valueOf(),
      parent_task: body.parent_task,
    });
    notifyProjectUpdates(socket, body.task_id);
    return;
  } catch (error) {
    log_error(error);
  }

  socket.emit(SocketEvents.TASK_TIMER_START.toString(), null);
}
