import { AuditActor, recordAuditEvent } from "./audit.service";
import { badRequest, notFound } from "./errors";
import { Queryable } from "./types";

/**
 * A client's account owner: the team member who looks after it. It lets them work with this client in
 * the Client Portal section (see staff-access.ts).
 */

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A team member id or null (no owner) from a request body, or a 400. */
export function parseAccountOwnerId(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !UUID_SHAPE.test(value)) {
    throw badRequest("Choose a team member as the account owner", "INVALID_ACCOUNT_OWNER");
  }
  return value;
}

/**
 * Sets or clears the account owner of a live client of the team, with an audit event. The member must
 * be an active, non-guest member of the same team. Pass a transaction as `tx`.
 */
export async function setAccountOwner(
  tx: Queryable,
  input: { teamId: string; organizationId: string; teamMemberId: string | null; actor: AuditActor }
): Promise<void> {
  const { teamId, organizationId, teamMemberId, actor } = input;

  const client = await tx.query(
    `SELECT COALESCE(NULLIF(TRIM(company_name), ''), name) AS name, account_owner_id
       FROM clients
      WHERE id = $1 AND team_id = $2 AND deleted_at IS NULL
      FOR UPDATE`,
    [organizationId, teamId]
  );
  if (client.rows.length === 0) throw notFound("Client");

  let ownerName: string | null = null;
  if (teamMemberId) {
    const member = await tx.query(
      `SELECT u.name
         FROM team_members tm
         JOIN users u ON u.id = tm.user_id
        WHERE tm.id = $1 AND tm.team_id = $2 AND tm.active IS TRUE AND COALESCE(tm.is_guest, FALSE) IS FALSE`,
      [teamMemberId, teamId]
    );
    if (member.rows.length === 0) {
      throw badRequest("The account owner must be an active member of this workspace", "INVALID_ACCOUNT_OWNER");
    }
    ownerName = member.rows[0].name;
  }

  const previous: string | null = client.rows[0].account_owner_id ?? null;
  if (previous === teamMemberId) return;

  await tx.query(`UPDATE clients SET account_owner_id = $3, updated_at = NOW() WHERE id = $1 AND team_id = $2`, [
    organizationId,
    teamId,
    teamMemberId,
  ]);

  const clientName: string = client.rows[0].name;
  await recordAuditEvent(tx, {
    teamId,
    event: "Account owner changed",
    actor,
    clientId: organizationId,
    clientName,
    targetType: "client",
    targetId: organizationId,
    targetLabel: `${clientName} · ${ownerName ?? "No account owner"}`,
    metadata: { from: previous, to: teamMemberId },
  });
}
