import { Response } from "express";
import db from "../../config/db";
import { IWorkLenzRequest } from "../../interfaces/worklenz-request";
import { PublicApiError } from "../errors";
import { cursorTimestampSql, decodeCursor, encodeCursor, toIsoUtc } from "../pagination";
import { plainText, searchPatterns } from "../text";
import { listClientsQuerySchema, parseOrThrow } from "../validation";

const CLIENT_SORT_KEY = "created_at_desc";

interface IClientDbRow {
  cursor_at: string;
  id: string;
  name: string;
  status: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

/**
 * Matches ClientsController.get / getLookup visibility: all non-guest team members may list
 * clients in their team, returning non-PII directory fields only (no email/phone/address/codes).
 */
export const listClients = async (req: IWorkLenzRequest, res: Response): Promise<Response> => {
  const user = req.user;
  const auth = req.publicApiAuth;
  if (!user?.id || !auth) {
    throw new PublicApiError(401, "unauthorized", "Authentication required.");
  }

  const query = parseOrThrow(listClientsQuerySchema, req.query);
  const cursor = decodeCursor(query.cursor, CLIENT_SORT_KEY);

  const params: unknown[] = [auth.teamId];
  const conditions: string[] = [
    "c.team_id = $1",
    "c.deleted_at IS NULL",
  ];

  if (query.search) {
    params.push(searchPatterns(query.search));
    conditions.push(`c.name ILIKE ANY($${params.length}::text[])`);
  }

  if (cursor) {
    params.push(cursor.t, cursor.id);
    conditions.push(
      `(c.created_at < $${params.length - 1}::timestamptz OR (c.created_at = $${params.length - 1}::timestamptz AND c.id < $${params.length}::uuid))`
    );
  }

  params.push(query.limit + 1);
  const limitParam = params.length;

  const result = await db.query(
    `SELECT c.id,
            ${cursorTimestampSql("c.created_at")} AS cursor_at,
            c.name,
            c.status,
            c.created_at,
            c.updated_at
       FROM clients c
      WHERE ${conditions.join(" AND ")}
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT $${limitParam}`,
    params
  );

  const rows = result.rows as IClientDbRow[];
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const last = page[page.length - 1];

  return res.status(200).json({
    data: page.map((row) => ({
      id: row.id,
      name: plainText(row.name),
      status: row.status ?? null,
      created_at: toIsoUtc(row.created_at),
      updated_at: toIsoUtc(row.updated_at),
    })),
    next_cursor: hasMore && last ? encodeCursor(CLIENT_SORT_KEY, last.cursor_at, last.id) : null,
  });
};
