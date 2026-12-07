import {Server, Socket} from "socket.io";
import db from "../../config/db";
import {SocketEvents} from "../events";

import {log_error} from "../util";
import TasksControllerV2 from "../../controllers/tasks-controller-v2";

interface IProjectSubscribeRequest {
  mode: number;
  project_id: string;
  user_id: string;
  team_member_id: string;
}

export async function on_project_subscriber_change(_io: Server, socket: Socket, data?: IProjectSubscribeRequest) {
  if (!data) return;

  try {
    const isSubscribe = data.mode == 0;
    // user_id and team_member_id must be the same active member of the project's team
    const q = isSubscribe
      ? `INSERT INTO project_subscribers (user_id, project_id, team_member_id)
         SELECT tm.user_id, p.id, tm.id
         FROM projects p
                JOIN team_members tm ON tm.team_id = p.team_id
         WHERE p.id = $2 AND tm.id = $3 AND tm.user_id = $1
         ON CONFLICT (user_id, project_id, team_member_id) DO NOTHING;`
      : `DELETE
         FROM project_subscribers ps
         USING projects p, team_members tm
         WHERE ps.user_id = $1
           AND ps.project_id = $2
           AND ps.team_member_id = $3
           AND p.id = ps.project_id
           AND tm.id = ps.team_member_id
           AND tm.team_id = p.team_id;`;
    await db.query(q, [data.user_id, data.project_id, data.team_member_id]);

    const subscribers = await TasksControllerV2.getProjectSubscribers(data.project_id);
    socket.emit(SocketEvents.PROJECT_SUBSCRIBERS_CHANGE.toString(), subscribers);

    return;
  } catch (error) {
    log_error(error);
  }
}
