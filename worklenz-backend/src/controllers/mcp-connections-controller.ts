import HandleExceptions from "../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { listUserConnections, listWorkspaceConnections, revokeConnectionById } from "../mcp/connections";
import { getResourceUrl } from "../mcp/config";
import { ServerResponse } from "../models/server-response";
import { canUseFeature } from "../shared/entitlements/gates";
import WorklenzControllerBase from "./worklenz-controller-base";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default class McpConnectionsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async list(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user;
    if (!user?.id || !user?.team_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required."));
    }

    const isAdmin = !!(user.owner || user.is_admin);
    const isGuest = !!user.is_guest;
    const canUseMcp = !isGuest && canUseFeature(user, "mcp_hosted");

    const [myConnections, workspaceConnections] = await Promise.all([
      listUserConnections(user.id, user.team_id),
      isAdmin ? listWorkspaceConnections(user.team_id, user.id) : Promise.resolve([]),
    ]);

    return res.status(200).send(
      new ServerResponse(true, {
        mcp_url: getResourceUrl(),
        can_use_mcp: canUseMcp,
        is_guest: isGuest,
        is_admin: isAdmin,
        workspace_name: user.team_name ?? null,
        my_connections: myConnections,
        workspace_connections: workspaceConnections,
      })
    );
  }

  @HandleExceptions()
  public static async revoke(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = req.user;
    if (!user?.id || !user?.team_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required."));
    }

    const connectionId = req.params.id;
    if (!connectionId || !UUID_RE.test(connectionId)) {
      return res.status(400).send(new ServerResponse(false, { code: "invalid_id" }, "Invalid connection ID."));
    }

    const isAdmin = !!(user.owner || user.is_admin);
    const revoked = await revokeConnectionById(connectionId, user.id, user.team_id, isAdmin);
    if (!revoked) {
      return res.status(404).send(new ServerResponse(false, { code: "not_found" }, "Connection not found."));
    }

    return res.status(200).send(new ServerResponse(true, { id: connectionId }, "Connection revoked."));
  }
}
