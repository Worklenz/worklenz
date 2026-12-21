import db from "../../config/db";
import { IO } from "../io";

export const ORG_ENTITLEMENTS_UPDATED_EVENT = "org:entitlements_updated";

export interface IOrgEntitlementsUpdatedPayload {
  owner_id: string;
  reason: string;
  timestamp: string;
}

/**
 * Broadcast `org:entitlements_updated` to all connected sockets belonging to an
 * organization's owner and active team members.
 *
 * Fails gracefully when Socket.IO is not initialized (e.g. unit tests, CLI) or
 * when querying team members fails, so callers never fail a billing/trial flow.
 */
export async function emitOrgEntitlementsUpdated(ownerId: string, reason: string): Promise<void> {
  if (!ownerId) return;
  const io = IO.getInstance();
  if (!io) return;

  const payload: IOrgEntitlementsUpdatedPayload = {
    owner_id: ownerId,
    reason,
    timestamp: new Date().toISOString(),
  };

  try {
    const result = await db.query(
      `SELECT DISTINCT tm.user_id
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       WHERE t.user_id = $1
         AND tm.user_id IS NOT NULL
         AND tm.active IS TRUE`,
      [ownerId],
    );

    const userIds = new Set<string>([ownerId]);
    for (const row of result.rows ?? []) {
      if (row.user_id) userIds.add(row.user_id);
    }

    for (const userId of userIds) {
      IO.emitToRoom(`user:${userId}`, ORG_ENTITLEMENTS_UPDATED_EVENT, payload);
    }
  } catch {
    try {
      IO.emitToRoom(`user:${ownerId}`, ORG_ENTITLEMENTS_UPDATED_EVENT, payload);
    } catch {
      // Never throw from event broadcast
    }
  }
}
