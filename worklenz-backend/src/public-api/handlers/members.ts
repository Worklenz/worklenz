import { Response } from "express";
import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { PublicApiError } from "../errors";
import { cursorTimestampSql, decodeCursor, encodeCursor, toIsoUtc } from "../pagination";
import { plainText, searchPatterns } from "../text";
import { listMembersQuerySchema, parseOrThrow } from "../validation";
import { canViewProject } from "./visibility";

const MEMBER_SORT_KEY = "created_at_asc";

interface IMemberDbRow {
  cursor_at: string;
  id: string;
  user_id: string | null;
  name: string | null;
  email: string | null;
  role_name: string | null;
  active: boolean;
  created_at: Date | string;
}

export const listMembers = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  const query = parseOrThrow(listMembersQuerySchema, req.query);
  const cursor = decodeCursor(query.cursor, MEMBER_SORT_KEY);

  if (query.project_id) {
    const visible = await canViewProject(user, query.project_id);
    if (!visible) {
      throw new PublicApiError(404, "not_found", "Project not found.");
    }
  }

  const params: unknown[] = [auth.teamId];
  const conditions: string[] = [
    "tm.team_id = $1",
    "tm.active IS TRUE",
    // Match TeamMembersController.get: exclude pure-guest memberships.
    `NOT EXISTS (
       SELECT 1
         FROM project_members pm_guest
        WHERE pm_guest.team_member_id = tm.id
          AND pm_guest.project_access_level_id = (SELECT id FROM project_access_levels WHERE key = 'GUEST')
          AND NOT EXISTS (
            SELECT 1
              FROM project_members pm_non_guest
             WHERE pm_non_guest.team_member_id = tm.id
               AND pm_non_guest.project_access_level_id <> (SELECT id FROM project_access_levels WHERE key = 'GUEST')
          )
     )`,
    "NOT (COALESCE(tm.is_guest, FALSE) = TRUE AND COALESCE(r.owner, FALSE) = FALSE AND COALESCE(r.admin_role, FALSE) = FALSE)",
  ];

  if (query.project_id) {
    params.push(query.project_id);
    conditions.push(
      `EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = $${params.length} AND pm.team_member_id = tm.id)`
    );
  }

  if (query.search) {
    params.push(searchPatterns(query.search));
    conditions.push(`(tmiv.name ILIKE ANY($${params.length}::text[]) OR tmiv.email ILIKE ANY($${params.length}::text[]))`);
  }

  if (cursor) {
    params.push(cursor.t, cursor.id);
    conditions.push(
      `(tm.created_at > $${params.length - 1}::timestamptz OR (tm.created_at = $${params.length - 1}::timestamptz AND tm.id > $${params.length}::uuid))`
    );
  }

  params.push(query.limit + 1);
  const limitParam = params.length;

  const result = await db.query(
    `SELECT tm.id,
            ${cursorTimestampSql("tm.created_at")} AS cursor_at,
            tm.user_id,
            tmiv.name,
            tmiv.email,
            r.name AS role_name,
            COALESCE(tm.active, FALSE) AS active,
            tm.created_at
       FROM team_members tm
       LEFT JOIN team_member_info_view tmiv ON tmiv.team_member_id = tm.id
       LEFT JOIN roles r ON r.id = tm.role_id
      WHERE ${conditions.join(" AND ")}
      ORDER BY tm.created_at ASC, tm.id ASC
      LIMIT $${limitParam}`,
    params
  );

  const rows = result.rows as IMemberDbRow[];
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];

  return res.status(200).json({
    data: page.map((row) => ({
      id: row.id,
      user_id: row.user_id,
      name: plainText(row.name),
      email: row.email ?? null,
      role: row.role_name ?? null,
      active: Boolean(row.active),
      created_at: toIsoUtc(row.created_at),
    })),
    next_cursor: hasMore && last ? encodeCursor(MEMBER_SORT_KEY, last.cursor_at, last.id) : null,
  });
};
