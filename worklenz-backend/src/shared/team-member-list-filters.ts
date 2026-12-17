/** Filters for the team members list (Settings → Team Members). */

export const UNASSIGNED_FILTER_VALUE = "unassigned";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Values match the role_level CASE in TeamMembersController.get()
const ACCESS_LEVELS: Record<string, number> = {
  owner: 1,
  admin: 2,
  "team-lead": 3,
  member: 4,
};

const PENDING_INVITATION_SQL = `EXISTS(SELECT 1
          FROM email_invitations
          WHERE email_invitations.team_member_id = team_members.id
            AND email_invitations.team_id = team_members.team_id)`;

const STATUS_CONDITIONS: Record<string, string> = {
  active: `(team_members.active IS TRUE AND NOT ${PENDING_INVITATION_SQL})`,
  pending: PENDING_INVITATION_SQL,
  deactivated: "team_members.active IS FALSE",
};

const toList = (value: unknown): string[] =>
  typeof value === "string"
    ? value.split(",").map(item => item.trim()).filter(Boolean)
    : [];

// Own keys only, so input like "toString" cannot pick up an inherited member.
const lookup = <T>(map: Record<string, T>, keys: string[]): T[] =>
  keys
    .filter(key => Object.prototype.hasOwnProperty.call(map, key))
    .map(key => map[key]);

/**
 * Builds the extra WHERE conditions for the members list from the query string.
 * Unknown values are ignored, so raw input never reaches the SQL text.
 *
 * @param query request query: department, practice, access and status as comma separated lists
 * @param roleLevelExpr SQL expression that yields a member's access level
 * @param paramStart number of the first free SQL placeholder
 * @returns `sql` (empty, or starting with " AND ") and the values for its placeholders
 */
export function buildTeamMemberListFilters(
  query: Record<string, unknown>,
  roleLevelExpr: string,
  paramStart: number,
): { sql: string; params: unknown[] } {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const addParam = (value: unknown) => `$${paramStart + params.push(value) - 1}`;

  const addAssignmentFilter = (value: unknown, column: string) => {
    const values = toList(value);
    const ids = values.filter(item => UUID_PATTERN.test(item));
    const parts: string[] = [];

    if (ids.length) parts.push(`${column} = ANY(${addParam(ids)}::UUID[])`);
    if (values.includes(UNASSIGNED_FILTER_VALUE)) parts.push(`${column} IS NULL`);
    if (parts.length) conditions.push(`(${parts.join(" OR ")})`);
  };

  addAssignmentFilter(query.department, "team_members.department_id");
  addAssignmentFilter(query.practice, "team_members.practice_id");

  const levels = lookup(ACCESS_LEVELS, toList(query.access));
  if (levels.length) {
    conditions.push(`${roleLevelExpr} = ANY(${addParam(levels)}::INT[])`);
  }

  const statuses = lookup(STATUS_CONDITIONS, toList(query.status));
  if (statuses.length) conditions.push(`(${statuses.join(" OR ")})`);

  return {
    sql: conditions.map(condition => ` AND ${condition}`).join(""),
    params,
  };
}
