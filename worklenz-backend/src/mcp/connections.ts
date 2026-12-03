import db from "../config/db";
import { McpScope } from "./types";

export interface IMcpConnectionSummary {
  id: string;
  client_name: string;
  scopes: McpScope[];
  created_at: string;
  last_used_at: string | null;
  access_token_expires_at: string;
  refresh_token_expires_at: string;
  user_id?: string;
  user_name?: string;
  user_email?: string;
  is_own?: boolean;
}

export const listUserConnections = async (userId: string, teamId: string): Promise<IMcpConnectionSummary[]> => {
  const result = await db.query(
    `SELECT c.id, cl.client_name, c.scopes, c.created_at, c.last_used_at,
            c.access_token_expires_at, c.refresh_token_expires_at
       FROM mcp_connections c
       JOIN mcp_oauth_clients cl ON cl.id = c.client_id
      WHERE c.user_id = $1
        AND c.team_id = $2
        AND c.revoked_at IS NULL
        AND c.refresh_token_expires_at > NOW()
      ORDER BY c.last_used_at DESC NULLS LAST, c.created_at DESC`,
    [userId, teamId]
  );
  return result.rows as IMcpConnectionSummary[];
};

export const listWorkspaceConnections = async (teamId: string, currentUserId: string): Promise<IMcpConnectionSummary[]> => {
  const result = await db.query(
    `SELECT c.id, cl.client_name, c.scopes, c.created_at, c.last_used_at,
            c.access_token_expires_at, c.refresh_token_expires_at,
            c.user_id, u.name AS user_name, u.email AS user_email,
            (c.user_id = $2) AS is_own
       FROM mcp_connections c
       JOIN mcp_oauth_clients cl ON cl.id = c.client_id
       JOIN users u ON u.id = c.user_id
       JOIN team_members tm ON tm.user_id = c.user_id AND tm.team_id = c.team_id AND tm.active IS TRUE
      WHERE c.team_id = $1
        AND c.revoked_at IS NULL
        AND c.refresh_token_expires_at > NOW()
      ORDER BY c.last_used_at DESC NULLS LAST, c.created_at DESC`,
    [teamId, currentUserId]
  );
  return result.rows as IMcpConnectionSummary[];
};

export const revokeConnectionsForTeamMember = async (
  teamMemberId: string,
  actorUserId?: string,
  queryable: { query: typeof db.query } = db
): Promise<void> => {
  await queryable.query(
    `UPDATE mcp_connections c
        SET revoked_at = NOW(),
            revoked_by = $2,
            updated_at = NOW()
       FROM team_members tm
      WHERE tm.id = $1
        AND c.user_id = tm.user_id
        AND c.team_id = tm.team_id
        AND c.revoked_at IS NULL`,
    [teamMemberId, actorUserId ?? null]
  );
};

export const revokeConnectionsForUserInTeam = async (
  userId: string,
  teamId: string,
  actorUserId?: string,
  queryable: { query: typeof db.query } = db
): Promise<void> => {
  await queryable.query(
    `UPDATE mcp_connections
        SET revoked_at = NOW(),
            revoked_by = $3,
            updated_at = NOW()
      WHERE user_id = $1
        AND team_id = $2
        AND revoked_at IS NULL`,
    [userId, teamId, actorUserId ?? null]
  );
};

export const revokeConnectionById = async (
  connectionId: string,
  actorUserId: string,
  teamId: string,
  isAdmin: boolean
): Promise<boolean> => {
  const result = await db.query(
    `UPDATE mcp_connections
        SET revoked_at = NOW(),
            revoked_by = $2,
            updated_at = NOW()
      WHERE id = $1
        AND team_id = $3
        AND revoked_at IS NULL
        AND ($4::boolean OR user_id = $2)
     RETURNING id`,
    [connectionId, actorUserId, teamId, isAdmin]
  );
  return result.rows.length > 0;
};
