import { Socket } from "socket.io";
import db from "../config/db";
import { SocketEvents as E } from "./events";
import { CLIENT_PORTAL_SOCKET } from "./client-portal-room";
import { getLoggedInUserIdFromSocket } from "./util";

const readEvents = new Set([
  E.LOGIN, E.GET_TASK_PROGRESS, E.GET_TASK_SUBTASKS_COUNT, E.GET_DONE_STATUSES,
  E.JOIN_OR_LEAVE_PROJECT_ROOM, E.JOIN_OR_LEAVE_REPORTING_ROOM, E.JOIN_OR_LEAVE_DOCUMENT_ROOM,
  E.CHAT_JOIN, E.CHAT_LEAVE, E.CHAT_TYPING, E.CHAT_MESSAGE_READ,
].map(String).concat(["client_portal:connect", CLIENT_PORTAL_SOCKET.JOIN_ROOM]));

const projectEvents = new Set([E.QUICK_TASK, E.PROJECT_SUBSCRIBERS_CHANGE, E.PROJECT_HEALTH_CHANGE,
  E.PROJECT_START_DATE_CHANGE, E.PROJECT_END_DATE_CHANGE, E.PROJECT_STATUS_CHANGE,
  E.PROJECT_CATEGORY_CHANGE, E.TASK_SORT_ORDER_CHANGE, E.SCHEDULE_MEMBER_ALLOCATION_CREATE,
  E.SCHEDULE_MEMBER_START_DATE_CHANGE, E.SCHEDULE_MEMBER_END_DATE_CHANGE, E.CUSTOM_COLUMN_PINNED_CHANGE,
  E.CUSTOM_COLUMN_CREATED]);
const templateEvents = new Set([E.PT_QUICK_TASK, E.PT_NAME_CHANGE, E.PT_TASK_SORT_ORDER_CHANGE]);

interface ICommand {
  project_id?: string;
  task_id?: string;
  parent_task_id?: string;
  phase_id?: string;
  team_id?: string;
  template_id?: string;
  task?: { id?: string };
  task_updates?: Array<{task_id?: string}>;
  allocation_ids?: string[];
}

const sources = {
  project: "SELECT team_id FROM projects WHERE id = ANY($1::uuid[])",
  task: "SELECT p.team_id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ANY($1::uuid[])",
  phase: "SELECT p.team_id FROM project_phases ph JOIN projects p ON p.id = ph.project_id WHERE ph.id = ANY($1::uuid[])",
  template: "SELECT team_id FROM custom_project_templates WHERE id = ANY($1::uuid[])",
  templateTask: "SELECT p.team_id FROM cpt_tasks t JOIN custom_project_templates p ON p.id = t.template_id WHERE t.id = ANY($1::uuid[])",
  allocation: "SELECT p.team_id FROM project_member_allocations a JOIN projects p ON p.id = a.project_id WHERE a.id = ANY($1::uuid[])",
  team: "SELECT id AS team_id FROM teams WHERE id = ANY($1::uuid[])",
};

type Source = keyof typeof sources;

function commandTargets(event: E, body: ICommand): Array<[Source, string[]]> {
  const result: Array<[Source, string[]]> = [];
  function add(source: Source, ...ids: Array<string | undefined>) {
    const present = ids.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (present.length) result.push([source, present]);
  }
  if (projectEvents.has(event)) add("project", body.project_id);
  else if (templateEvents.has(event)) add("template", body.template_id);
  else if (event === E.CREATE_PROJECT_CATEGORY) add("team", body.team_id);
  else if (event === E.PHASE_START_DATE_CHANGE || event === E.PHASE_END_DATE_CHANGE) add("phase", body.phase_id);
  else if (E[event]?.startsWith("PT_")) add("templateTask", body.task_id);
  else add("task", body.task_id, body.parent_task_id);

  if (event === E.CREATE_LABEL || event === E.PT_CREATE_LABEL) add("team", body.team_id);
  if (event === E.TASK_SORT_ORDER_CHANGE) add("task", body.task?.id, ...(body.task_updates ?? []).map(t => t.task_id));
  if (event === E.PT_TASK_SORT_ORDER_CHANGE) add("templateTask", body.task?.id);
  if (event === E.SCHEDULE_MEMBER_START_DATE_CHANGE || event === E.SCHEDULE_MEMBER_END_DATE_CHANGE) {
    add("allocation", ...(body.allocation_ids ?? []));
  }
  return result;
}

/** Recheck current membership on each write. Passport serializes only the user ID. */
export function guardMemberSocketWrites(socket: Socket) {
  return async (packet: [string, ...unknown[]], next: () => void) => {
    const [event, raw] = packet;
    if (readEvents.has(event)) return next();
    const portalActor = (socket as Socket & {user?: {id: string; type: string; teamId?: string}}).user;
    const sessionId = getLoggedInUserIdFromSocket(socket);
    const chat = event === String(E.CHAT_SEND_MESSAGE);
    const userId = chat && portalActor?.type === "team_member" ? portalActor.id : sessionId;
    if (chat && portalActor?.type === "client" && !sessionId) return next();
    const reject = (error_code: string, status: number) => {
      const failure = { done: false, success: false, error_code, status };
      const acknowledge = packet[packet.length - 1];
      if (typeof acknowledge === "function") acknowledge(failure);
      socket.emit("error", failure);
    };
    if (!userId) return reject("UNAUTHORIZED", 401);
    try {
      const memberships = await db.query(
        "SELECT team_id FROM team_members WHERE user_id = $1 AND active IS TRUE AND is_read_only IS TRUE",
        [userId]
      );
      if (!memberships.rows.length) return next();
      const restrictedTeams = new Set(memberships.rows.map((r: {team_id: string}) => r.team_id));
      const body: ICommand = typeof raw === "string" ? JSON.parse(raw) : raw;
      const targets: Array<[Source, string[]]> = chat && portalActor?.teamId
        ? [["team", [portalActor.teamId]]]
        : commandTargets(Number(event), body);
      if (!targets.length) return reject("MEMBER_READ_ONLY", 403);
      for (const [source, ids] of targets) {
        const result = await db.query(sources[source], [ids]);
        if (result.rows.length !== new Set(ids).size || result.rows.some(row => restrictedTeams.has(row.team_id))) {
          return reject("MEMBER_READ_ONLY", 403);
        }
      }
    } catch {
      return reject("MEMBER_ACCESS_CHECK_FAILED", 503);
    }
    return next();
  };
}
