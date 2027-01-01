import type { PoolClient } from "pg";
import db from "../config/db";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import { LOG_DESCRIPTIONS } from "../shared/constants";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import { getCurrentProjectsCount, getFreePlanSettings } from "../shared/paddle-utils";
import { log_error } from "../shared/utils";
import { generateProjectKey } from "../utils/generate-project-key";
import { ActivityLoggingService } from "./activity-logging.service";
import { AuditActor, logAuditEvent } from "./audit-log.service";

export type ProjectCreateErrorCode =
  | "FREE_PLAN_LIMIT"
  | "DUPLICATE_PROJECT_NAME"
  | "CLIENT_NOT_FOUND"
  | "STATUS_NOT_FOUND"
  | "INVALID_KEY"
  | "DUPLICATE_PROJECT_KEY";

export class ProjectCreateError extends Error {
  public readonly code: ProjectCreateErrorCode;
  public readonly status: number;

  constructor(code: ProjectCreateErrorCode, message: string, status: number) {
    super(message);
    this.name = "ProjectCreateError";
    this.code = code;
    this.status = status;
  }
}

export interface CreateProjectInput {
  teamId: string;
  userId: string;
  organizationId?: string | null;
  actor?: AuditActor | null;
  /** Payload passed to PostgreSQL `create_project(_body json)`. */
  payload: Record<string, unknown>;
  /** Optional explicit client_id to bind strictly within teamId (never creates a client by name). */
  clientId?: string | null;
  /** Optional explicit project key (1-5 chars, uppercased). When omitted, auto-generated. */
  explicitKey?: string | null;
  /** Optional free-plan gate context. */
  freePlan?: {
    isFreePlan: boolean;
    ownerId?: string | null;
  };
  /** Optional project priority_id to persist after creation. */
  priorityId?: string | null;
}

export interface CreateProjectResult {
  project: {
    id: string;
    name: string;
    project_type?: string;
    [key: string]: unknown;
  };
}

const DEFAULT_SPRINT_NAME = "Sprint 1";
const DEFAULT_SPRINT_COLOR = "#fbc84c";

export const getTeamProjectKeys = async (
  queryable: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> },
  teamId: string
): Promise<string[]> => {
  try {
    const result = await queryable.query("SELECT key FROM projects WHERE team_id = $1;", [teamId]);
    return (result.rows as Array<{ key?: string | null }>)
      .map((project) => project.key)
      .filter((key): key is string => Boolean(key));
  } catch {
    return [];
  }
};

export const assertFreePlanProjectLimit = async (
  freePlan?: { isFreePlan: boolean; ownerId?: string | null }
): Promise<void> => {
  if (!freePlan?.isFreePlan || !freePlan.ownerId || isSelfHostedDeployment()) return;

  const limits = await getFreePlanSettings();
  const projectsCount = await getCurrentProjectsCount(freePlan.ownerId);
  const projectsLimit = parseInt(limits.projects_limit, 10);

  if (parseInt(projectsCount, 10) >= projectsLimit) {
    throw new ProjectCreateError(
      "FREE_PLAN_LIMIT",
      `Sorry, the free plan cannot have more than ${projectsLimit} projects.`,
      403
    );
  }
};

const createDefaultSprint = async (client: PoolClient, projectId: string): Promise<void> => {
  await client.query(
    `INSERT INTO project_phases (name, color_code, project_id, sort_index, sprint_status)
     SELECT $2, $3, $1, 1, 'planned'
      WHERE NOT EXISTS (SELECT 1 FROM project_phases WHERE project_id = $1);`,
    [projectId, DEFAULT_SPRINT_NAME, DEFAULT_SPRINT_COLOR]
  );
};

const isProjectExistsPgError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return message.includes("PROJECT_EXISTS_ERROR");
};

const normalizeDateOnly = (value: unknown): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return value.toString().split("T")[0];
};

/**
 * Shared project creation service used by both internal ProjectsManageController.create
 * and Public API POST /v1/projects.
 *
 * Runs DB creation (including optional client_id binding, priority, and software default sprint)
 * in a single transaction, then emits best-effort activity/audit logs after commit.
 */
export async function createProjectRecord(
  input: CreateProjectInput
): Promise<CreateProjectResult> {
  await assertFreePlanProjectLimit(input.freePlan);

  const client = await db.pool.connect();
  let transactionStarted = false;
  let createdProject: CreateProjectResult["project"] | undefined;
  const projectName = String(input.payload.name ?? "").trim();

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    if (input.clientId) {
      const clientCheck = await client.query(
        `SELECT id FROM clients WHERE id = $1::UUID AND team_id = $2::UUID AND deleted_at IS NULL LIMIT 1;`,
        [input.clientId, input.teamId]
      );
      if (!clientCheck.rows.length) {
        throw new ProjectCreateError("CLIENT_NOT_FOUND", "Client not found.", 404);
      }
    }

    let key: string | null;
    if (input.explicitKey !== undefined && input.explicitKey !== null) {
      const normalizedKey = input.explicitKey.trim().toUpperCase();
      if (!normalizedKey || normalizedKey.length > 5) {
        throw new ProjectCreateError(
          "INVALID_KEY",
          "The project key must be between 1 and 5 characters.",
          400
        );
      }
      key = normalizedKey;
    } else {
      const existingKeys = await getTeamProjectKeys(client, input.teamId);
      key = generateProjectKey(projectName, existingKeys) || null;
    }

    const body: Record<string, unknown> = {
      ...input.payload,
      team_id: input.teamId,
      user_id: input.userId,
      folder_id: input.payload.folder_id || null,
      category_id:
        typeof input.payload.category_id === "string"
          ? input.payload.category_id.trim() || null
          : null,
      client_name: input.clientId
        ? null
        : typeof input.payload.client_name === "string"
          ? input.payload.client_name.trim() || null
          : null,
      project_created_log: input.payload.project_created_log ?? LOG_DESCRIPTIONS.PROJECT_CREATED,
      project_member_added_log:
        input.payload.project_member_added_log ?? LOG_DESCRIPTIONS.PROJECT_MEMBER_ADDED,
      project_manager_id: input.payload.project_manager_id ?? null,
      priority_id: input.priorityId ?? input.payload.priority_id ?? null,
      project_type: input.payload.project_type === "software" ? "software" : "general",
      key,
    };

    if (body.start_date) body.start_date = normalizeDateOnly(body.start_date);
    if (body.end_date) body.end_date = normalizeDateOnly(body.end_date);

    let result;
    try {
      result = await client.query(`SELECT create_project($1) AS project;`, [JSON.stringify(body)]);
    } catch (error) {
      if (isProjectExistsPgError(error)) {
        throw new ProjectCreateError(
          "DUPLICATE_PROJECT_NAME",
          `A project with the name "${projectName}" already exists. Please choose a different name.`,
          409
        );
      }
      const pgError = error as { code?: string; constraint?: string };
      if (pgError?.code === "23505" && pgError.constraint === "projects_key_team_id_uindex") {
        throw new ProjectCreateError(
          "DUPLICATE_PROJECT_KEY",
          `The project key "${key}" is already in use.`,
          409
        );
      }
      throw error;
    }

    createdProject = result.rows[0]?.project as CreateProjectResult["project"] | undefined;
    if (!createdProject?.id) {
      throw new Error("Failed to create project.");
    }

    if (input.clientId) {
      await client.query(
        `UPDATE projects SET client_id = $1::UUID WHERE id = $2::UUID AND team_id = $3::UUID;`,
        [input.clientId, createdProject.id, input.teamId]
      );
    }

    if (body.priority_id !== undefined) {
      await client.query(
        `UPDATE projects SET priority_id = $2::UUID WHERE id = $1::UUID AND team_id = $3::UUID;`,
        [createdProject.id, (body.priority_id as string | null) ?? null, input.teamId]
      );
    }

    if (createdProject.project_type === "software") {
      await createDefaultSprint(client, createdProject.id);
    }

    await client.query("COMMIT");
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      await client.query("ROLLBACK").catch(log_error);
    }
    throw error;
  } finally {
    client.release();
  }

  // Post-commit best-effort logging: never fail the request after commit.
  try {
    await ActivityLoggingService.logProjectCreated(
      input.teamId,
      createdProject.id,
      input.userId,
      projectName
    );
  } catch (error) {
    log_error(error);
  }

  if (input.organizationId && input.actor) {
    try {
      logAuditEvent({
        organizationId: input.organizationId,
        teamId: input.teamId,
        actor: input.actor,
        eventType: AUDIT_EVENT_TYPE.PROJECT_CREATED.id,
        description: `Created project "${projectName}"`,
      });
    } catch (error) {
      log_error(error);
    }
  }

  return { project: createdProject };
}
