import db from "../config/db";

/**
 * Whether an email already takes a paid seat under the owner, by the same rule the seat count
 * (`current_count` in checkTeamSubscriptionStatus) uses: an active membership in one of the owner's
 * teams that is not guest-only. A guest-only address therefore still needs a seat when it is given
 * regular access.
 *
 * @param excludeTeamMemberId Membership to leave out, e.g. the one being reactivated.
 */
export async function hasCountedSeat(
  ownerId: string,
  email: string,
  excludeTeamMemberId?: string,
): Promise<boolean> {
  if (!ownerId || !email) return false;
  const result = await db.query(
    `SELECT EXISTS(
       SELECT 1
         FROM team_member_info_view tmiv
         JOIN teams t ON t.id = tmiv.team_id
         JOIN team_members tm ON tm.id = tmiv.team_member_id
        WHERE t.user_id = $1::UUID
          AND LOWER(tmiv.email) = LOWER(TRIM($2::TEXT))
          AND tm.active IS TRUE
          AND ($3::UUID IS NULL OR tm.id <> $3::UUID)
          AND NOT ${GUEST_ONLY_SQL}
     ) AS exists;`,
    [ownerId, email, excludeTeamMemberId ?? null],
  );
  return result.rows[0]?.exists === true;
}

/**
 * Seats a reactivation adds: 0 when the membership is guest-only or its email already holds a
 * seat through another active membership of the owner, otherwise 1.
 */
export async function getReactivationSeatIncrement(teamMemberId: string): Promise<number> {
  const result = await db.query(
    `SELECT tmiv.email, t.user_id AS owner_id, ${GUEST_ONLY_SQL} AS is_guest_only
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN team_member_info_view tmiv ON tmiv.team_member_id = tm.id
      WHERE tm.id = $1::UUID
      LIMIT 1;`,
    [teamMemberId],
  );
  const row = result.rows[0];
  if (!row) return 1;
  if (row.is_guest_only === true) return 0;
  return (await hasCountedSeat(row.owner_id, row.email, teamMemberId)) ? 0 : 1;
}

/** `tm` holds only GUEST project access (mirrors the exclusion in the seat count). */
const GUEST_ONLY_SQL = `EXISTS(
            SELECT 1
              FROM project_members pm_guest
             WHERE pm_guest.team_member_id = tm.id
               AND pm_guest.project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'GUEST')
               AND NOT EXISTS(
                 SELECT 1
                   FROM project_members pm_non_guest
                  WHERE pm_non_guest.team_member_id = tm.id
                    AND pm_non_guest.project_access_level_id <> (SELECT id FROM project_access_levels WHERE key = 'GUEST')
               )
          )`;
