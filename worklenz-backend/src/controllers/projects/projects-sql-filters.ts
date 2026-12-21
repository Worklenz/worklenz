import { SqlHelper } from "../../shared/sql-helpers";

/**
 * SQL fragment builders shared by the project list endpoints.
 *
 * Every user-supplied value is returned in `params` and referenced by a `$n`
 * placeholder starting at `paramOffset`; only whitelisted identifiers and
 * expressions are ever written into the SQL text.
 */

export interface SqlFilter {
  clause: string;
  params: string[];
}

/** Filter token meaning "rows where the column IS NULL". */
export const NONE_FILTER_SENTINEL = "none";

const splitIds = (text: string): string[] => text.split(" ").filter(id => id.trim());

/**
 * `AND <column> IN (...)`, where the "none" token additionally (or only)
 * matches NULL. `column` must be a trusted identifier, never request data.
 */
function buildNullableInFilter(column: string, text: string, paramOffset: number): SqlFilter {
  if (typeof text !== "string" || !text) return { clause: "", params: [] };

  const ids = splitIds(text);
  const includesNone = ids.includes(NONE_FILTER_SENTINEL);
  const realIds = ids.filter(id => id !== NONE_FILTER_SENTINEL);

  if (includesNone && realIds.length === 0) {
    return { clause: `AND ${column} IS NULL`, params: [] };
  }
  if (realIds.length === 0) return { clause: "", params: [] };

  const { clause } = SqlHelper.buildInClause(realIds, paramOffset);
  return {
    clause: includesNone
      ? `AND (${column} IS NULL OR ${column} IN (${clause}))`
      : `AND ${column} IN (${clause})`,
    params: realIds,
  };
}

export function buildCategoryFilter(text: string, paramOffset: number): SqlFilter {
  return buildNullableInFilter("category_id", text, paramOffset);
}

export function buildPriorityFilter(text: string, paramOffset: number): SqlFilter {
  return buildNullableInFilter("priority_id", text, paramOffset);
}

export function buildStatusFilter(text: string, paramOffset: number): SqlFilter {
  if (typeof text !== "string" || !text) return { clause: "", params: [] };
  const statusIds = splitIds(text);
  if (statusIds.length === 0) return { clause: "", params: [] };
  const { clause } = SqlHelper.buildInClause(statusIds, paramOffset);
  return { clause: `AND status_id IN (${clause})`, params: statusIds };
}

/**
 * Client filter for both the outer `projects` query and the grouped
 * endpoint's inner `p2` alias. Both clauses share the same placeholders.
 */
export function buildClientFilter(text: string, paramOffset: number): SqlFilter & { innerClause: string } {
  const outer = buildNullableInFilter("projects.client_id", text, paramOffset);
  return {
    ...outer,
    innerClause: outer.clause.replace(/\bprojects\.client_id\b/g, "p2.client_id"),
  };
}

export function buildProjectTypeFilter(text: string, paramOffset: number): SqlFilter {
  if (typeof text !== "string" || !text) return { clause: "", params: [] };
  const types = text
    .split(" ")
    .map(type => type.trim())
    .filter(type => type === "software" || type === "general");
  if (types.length === 0) return { clause: "", params: [] };
  const { clause } = SqlHelper.buildInClause(types, paramOffset);
  return {
    clause: `AND COALESCE(project_type, 'general') IN (${clause})`,
    params: types,
  };
}

const hasOwn = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

const NATURAL_CATEGORY_SORT = `(
        SELECT
          REGEXP_REPLACE(
            REGEXP_REPLACE(name, '([0-9]+)', LPAD('\\1', 20, '0'), 'g'),
            '\\s+', ' ', 'g'
          )
        FROM project_categories
        WHERE id = projects.category_id
      )`;
const STATUS_SORT = `(SELECT sort_order FROM sys_project_statuses WHERE id = projects.status_id)`;
const PRIORITY_SORT = `(SELECT value FROM sys_project_priorities WHERE id = projects.priority_id)`;
const CLIENT_SORT = `(SELECT name FROM clients WHERE id = projects.client_id)`;
const WORKLENZ_ID_SORT = "to_jsonb(projects)->>'worklenz_id'";

/** Frontend sort keys → trusted ORDER BY expressions. */
const PROJECT_SORT_FIELDS: Record<string, string> = {
  name: "name",
  NAME: "name",
  updated_at: "updated_at",
  UPDATED_AT: "updated_at",
  created_at: "created_at",
  start_date: "start_date",
  end_date: "end_date",
  END_DATE: "end_date",
  project_type: "project_type",
  PROJECT_TYPE: "project_type",
  // Sort by the status's configured display order, not its UUID.
  status: STATUS_SORT,
  STATUS: STATUS_SORT,
  status_id: STATUS_SORT,
  // Natural sort so "Category 2" comes before "Category 10".
  category: NATURAL_CATEGORY_SORT,
  category_id: NATURAL_CATEGORY_SORT,
  CATEGORY: NATURAL_CATEGORY_SORT,
  client_name: CLIENT_SORT, // fix bug 751
  CLIENT: CLIENT_SORT,
  priority: PRIORITY_SORT,
  PRIORITY: PRIORITY_SORT,
  priority_id: PRIORITY_SORT,
  PRIORITY_ID: PRIORITY_SORT,
  priority_name: PRIORITY_SORT,
  PRIORITY_NAME: PRIORITY_SORT,
  project_owner: "owner_id",
  PROJECT_OWNER: "owner_id",
  WORKLENZ_ID: WORKLENZ_ID_SORT,
  worklenz_id: WORKLENZ_ID_SORT,
};

/** Plain `projects` columns that may also be requested as `projects.<column>`. */
const QUALIFIABLE_PROJECT_COLUMNS = new Set([
  "name", "updated_at", "created_at", "start_date", "end_date", "project_type", "owner_id",
]);

/**
 * Maps a requested project sort key to a trusted ORDER BY expression.
 * Anything not whitelisted falls back to `defaultField`, then `name`.
 */
export function mapProjectSortField(field: string | string[] | undefined, defaultField = "name"): string {
  const sortField = Array.isArray(field) ? field[0] : (field || defaultField);
  const resolve = (key: unknown): string | null => {
    if (typeof key !== "string") return null;
    if (hasOwn(PROJECT_SORT_FIELDS, key)) return PROJECT_SORT_FIELDS[key];
    const qualified = /^projects\.([a-z_]+)$/.exec(key);
    if (qualified && QUALIFIABLE_PROJECT_COLUMNS.has(qualified[1])) return `projects.${qualified[1]}`;
    return null;
  };
  return resolve(sortField) ?? resolve(defaultField) ?? "name";
}

/** True when the mapped expression sorts by a nullable lookup (client/category). */
export function isNullableLookupSort(sortExpression: string): boolean {
  return sortExpression === CLIENT_SORT || sortExpression === NATURAL_CATEGORY_SORT;
}

const MEMBER_SORT_FIELDS: Record<string, string> = {
  name: "name",
  email: "email",
  access: "role_level",
  role_level: "role_level",
  job_title: "job_title",
  all_tasks_count: "all_tasks_count",
  completed_tasks_count: "completed_tasks_count",
};

/** Maps a requested project-member sort key to a whitelisted column. */
export function mapMemberSortField(field: string | string[] | undefined, defaultField = "name"): string {
  const sortField = Array.isArray(field) ? field[0] : (field || defaultField);
  if (typeof sortField === "string" && hasOwn(MEMBER_SORT_FIELDS, sortField)) {
    return MEMBER_SORT_FIELDS[sortField];
  }
  return hasOwn(MEMBER_SORT_FIELDS, defaultField) ? MEMBER_SORT_FIELDS[defaultField] : "name";
}

/** Normalises the request's sort order to a literal SQL keyword. */
export function toSqlSortOrder(order: unknown): "ASC" | "DESC" {
  return order === "desc" || order === "DESC" || order === "descend" ? "DESC" : "ASC";
}
