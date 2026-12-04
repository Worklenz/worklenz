import { PoolClient } from "pg";
import db from "../config/db";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import { isEnforceMode } from "../shared/entitlements/gates";
import { CUSTOM_FIELDS_PER_PROJECT, UNLIMITED } from "../shared/entitlements/feature-registry";
import { resolveEntitlements, tierAtLeast } from "../shared/entitlements/resolve-entitlements";
import { checkTeamSubscriptionStatus } from "../shared/paddle-utils";

interface ICustomFieldOverage {
  error_code: "CUSTOM_FIELD_LIMIT_EXCEEDED";
  limit: number;
  current_count: number;
}

/** Call inside the transaction creating the columns. The project lock serializes concurrent creates. */
export async function getCustomFieldOverage(
  client: PoolClient, projectId: string, additionalColumns = 1
): Promise<ICustomFieldOverage | null> {
  if (isSelfHostedDeployment() || additionalColumns === 0) return null;
  const project = await client.query<{ team_id: string }>(
    "SELECT team_id FROM projects WHERE id = $1 FOR NO KEY UPDATE", [projectId]
  );
  if (!project.rows.length) throw new Error("Project not found");

  const plan = await checkTeamSubscriptionStatus(project.rows[0].team_id, client);
  if (!plan) throw new Error("Unable to determine the project's billing plan");
  const { tier } = resolveEntitlements(plan);
  // Until the matrix is enforced, Free keeps the same allowance as Pro.
  const limit = CUSTOM_FIELDS_PER_PROJECT[tier === "free" && !isEnforceMode() ? "pro" : tier];
  if (limit === UNLIMITED) return null;

  const count = await client.query<{ count: number }>(
    "SELECT COUNT(*)::INT AS count FROM cc_custom_columns WHERE project_id = $1", [projectId]
  );
  const currentCount = count.rows[0].count;
  return currentCount + additionalColumns > limit
    ? { error_code: "CUSTOM_FIELD_LIMIT_EXCEEDED", limit, current_count: currentCount }
    : null;
}

/**
 * Returns true when a custom column is read-only for value edits (4th+ column on plans below Business).
 * Uses deterministic ordering (created_at ASC, id ASC) to keep the first 3 columns editable.
 */
export async function isCustomColumnReadOnly(
  client: Pick<typeof db, "query">,
  projectId: string,
  columnId: string
): Promise<boolean> {
  if (isSelfHostedDeployment()) return false;

  const project = await client.query(
    "SELECT team_id FROM projects WHERE id = $1 LIMIT 1",
    [projectId]
  );
  if (!project.rows.length) return false;

  const plan = await checkTeamSubscriptionStatus(project.rows[0].team_id, client);
  if (plan && tierAtLeast(resolveEntitlements(plan), "business")) {
    return false;
  }

  const editable = await client.query(
    `SELECT id
     FROM cc_custom_columns
     WHERE project_id = $1
     ORDER BY created_at ASC, id ASC
     LIMIT 3`,
    [projectId]
  );

  return !(editable.rows as Array<{ id: string }>).some((row) => row.id === columnId);
}
