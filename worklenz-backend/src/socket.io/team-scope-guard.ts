import { Socket } from "socket.io";
import db from "../config/db";
import { SocketEvents as E } from "./events";
import { CLIENT_PORTAL_SOCKET } from "./client-portal-room";
import { getLoggedInUserIdFromSocket, log_error } from "./util";


interface ICommand {
  project_id?: string;
  task_id?: string;
  team_id?: string;
  team_member_id?: string;
  template_id?: string;
  task?: { id?: string };
  allocation_ids?: string[];
}

/** Resolves an object id to the team that owns it. */
const sources = {
  project: "SELECT team_id FROM projects WHERE id = ANY($1::uuid[])",
  task: "SELECT p.team_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ANY($1::uuid[])",
  template: "SELECT team_id FROM custom_project_templates WHERE id = ANY($1::uuid[])",
  templateTask: "SELECT p.team_id FROM cpt_tasks t JOIN custom_project_templates p ON p.id = t.template_id WHERE t.id = ANY($1::uuid[])",
  allocation: "SELECT p.team_id FROM project_member_allocations a JOIN projects p ON p.id = a.project_id WHERE a.id = ANY($1::uuid[])",
  team: "SELECT id AS team_id FROM teams WHERE id = ANY($1::uuid[])",
  teamMember: "SELECT team_id FROM team_members WHERE id = ANY($1::uuid[])",
};
type Source = keyof typeof sources;

function commandTargets(event: E, body: ICommand): Array<[Source, string[]]> {
  const result: Array<[Source, string[]]> = [];
  const add = (source: Source, ...ids: Array<string | undefined>) => {
    const present = ids.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (present.length) result.push([source, present]);
  };
  if (event === E.PROJECT_SUBSCRIBERS_CHANGE || event === E.SCHEDULE_MEMBER_ALLOCATION_CREATE ||
      event === E.CUSTOM_COLUMN_PINNED_CHANGE) {
    add("project", body.project_id);
  } else if (event === E.PT_QUICK_TASK || event === E.PT_NAME_CHANGE || event === E.PT_TASK_SORT_ORDER_CHANGE) {
    add("template", body.template_id);
  } else if (E[event]?.startsWith("PT_")) {
    add("templateTask", body.task_id);
  } else if (event === E.SCHEDULE_MEMBER_START_DATE_CHANGE || event === E.SCHEDULE_MEMBER_END_DATE_CHANGE) {
    add("project", body.project_id);
    add("allocation", ...(body.allocation_ids ?? []));
  } else {
    add("task", body.task_id);
  }
  if (event === E.PT_CREATE_LABEL) add("team", body.team_id);
  if (event === E.PT_TASK_SORT_ORDER_CHANGE) add("templateTask", body.task?.id);
  if (event === E.PROJECT_SUBSCRIBERS_CHANGE || event === E.SCHEDULE_MEMBER_ALLOCATION_CREATE) {
    add("teamMember", body.team_member_id);
  }
  return result;
}

/** Events a Client Portal (non-session) socket may emit. Everything else needs a staff session. */
const CLIENT_PORTAL_EVENTS = new Set<string>(
  [E.CHAT_SEND_MESSAGE, E.CHAT_JOIN, E.CHAT_LEAVE, E.CHAT_TYPING, E.CHAT_MESSAGE_READ]
    .map(String)
    .concat(["client_portal:connect", CLIENT_PORTAL_SOCKET.JOIN_ROOM])
);

/**
 * Handlers that take object ids from the message body and never check the caller themselves.
 * The caller must be an active member of the team that owns every referenced object.
 */
const TEAM_SCOPED_EVENTS = new Set<string>(
  [
    E.PT_QUICK_TASK, E.PT_NAME_CHANGE, E.PT_TASK_SORT_ORDER_CHANGE, E.PT_TASK_NAME_CHANGE,
    E.PT_TASK_TIME_ESTIMATION_CHANGE, E.PT_TASK_DESCRIPTION_CHANGE, E.PT_TASK_LABELS_CHANGE,
    E.PT_CREATE_LABEL, E.PT_TASK_PHASE_CHANGE, E.PT_TASK_STATUS_CHANGE, E.PT_TASK_PRIORITY_CHANGE,
    E.PROJECT_SUBSCRIBERS_CHANGE, E.SCHEDULE_MEMBER_ALLOCATION_CREATE,
    E.SCHEDULE_MEMBER_START_DATE_CHANGE, E.SCHEDULE_MEMBER_END_DATE_CHANGE,
    E.ROADMAP_SORT_ORDER_CHANGE, E.CUSTOM_COLUMN_PINNED_CHANGE,
    E.TASK_TIMER_START, E.TASK_TIMER_STOP,
  ].map(String)
);

/** Time tracking and project subscriptions are open to guest members; everything else excludes guests. */
const GUEST_ALLOWED_EVENTS = new Set<string>([E.TASK_TIMER_START, E.TASK_TIMER_STOP, E.PROJECT_SUBSCRIBERS_CHANGE].map(String));

function parseBody(raw: unknown): Record<string, any> | null {
  try {
    const body = typeof raw === "string" ? JSON.parse(raw) : raw;
    return body && typeof body === "object" ? (body as Record<string, any>) : null;
  } catch {
    return null;
  }
}

/**
 * Socket middleware that closes two gaps:
 *  1. Sockets without a staff session may only use the Client Portal events.
 *  2. Staff sockets may only touch objects owned by a team they are an active member of, for the
 *     handlers that do no authorization of their own.
 */
export function guardSocketTeamScope(socket: Socket) {
  return async (packet: [string, ...unknown[]], next: (err?: Error) => void) => {
    const [event, raw] = packet;
    const sessionId = getLoggedInUserIdFromSocket(socket);

    const acknowledge = packet[packet.length - 1];
    const reject = (error_code: string, status: number) => {
      const failure = { done: false, success: false, error_code, status };
      if (typeof acknowledge === "function") acknowledge(failure);
      socket.emit("error", failure);
    };

    if (!sessionId) {
      return CLIENT_PORTAL_EVENTS.has(event) ? next() : reject("UNAUTHORIZED", 401);
    }
    if (!TEAM_SCOPED_EVENTS.has(event)) return next();

    try {
      const body = parseBody(raw);
      if (!body) return reject("FORBIDDEN", 403);
      const targets: Array<[Source, string[]]> = commandTargets(Number(event), body);
      if (!targets.length) return reject("FORBIDDEN", 403);

      const teamIds = new Set<string>();
      for (const [source, ids] of targets) {
        const unique = new Set(ids);
        const result = await db.query(sources[source], [[...unique]]);
        if (result.rows.length !== unique.size) return reject("FORBIDDEN", 403);
        result.rows.forEach((row: { team_id: string }) => teamIds.add(row.team_id));
      }

      const guestClause = GUEST_ALLOWED_EVENTS.has(event) ? "" : "AND is_guest IS FALSE";
      const membership = await db.query(
        `SELECT team_id FROM team_members
          WHERE user_id = $1 AND active IS TRUE ${guestClause} AND team_id = ANY($2::uuid[])`,
        [sessionId, [...teamIds]]
      );
      const memberTeams = new Set(membership.rows.map((r: { team_id: string }) => r.team_id));
      if ([...teamIds].some(id => !memberTeams.has(id))) return reject("FORBIDDEN", 403);
    } catch (error) {
      log_error(error);
      return reject("ACCESS_CHECK_FAILED", 503);
    }
    return next();
  };
}
