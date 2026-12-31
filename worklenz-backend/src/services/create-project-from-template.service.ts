import db from "../config/db";
import ProjectTemplatesController, {
  CustomTemplateImportError,
  type CustomTemplateImportErrorCode,
} from "../controllers/project-templates/pt-templates-controller";
import type { IPassportSession } from "../interfaces/passport-session";
import { isSelfHostedDeployment } from "../shared/deployment-mode";
import { canUseFeature } from "../shared/entitlements/gates";
import { checkTeamSubscriptionStatus } from "../shared/paddle-utils";
import { hasTeamAdminPrivileges } from "../shared/team-permissions";

export { CustomTemplateImportError, type CustomTemplateImportErrorCode };

export interface CreateProjectFromCustomTemplateInput {
  teamId: string;
  actorUserId: string;
  templateId: string;
  name: string;
  clientId?: string | null;
  colorCode?: string | null;
  startDate?: string | null;
}

export interface CreateProjectFromCustomTemplateResult {
  projectId: string;
  skips: unknown[];
}

interface ActorMembershipRow {
  team_member_id: string;
  actor_name: string | null;
  actor_email: string | null;
  role_name: string | null;
  is_owner: boolean;
  is_admin: boolean;
  owner_id: string | null;
  organization_id: string | null;
}

function requireNonEmpty(value: string | null | undefined, label: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) {
    throw new CustomTemplateImportError(
      "INVALID_INPUT",
      `${label} is required.`,
      400
    );
  }
  return trimmed;
}

/**
 * Headless entrypoint to create a real project from a team's custom template
 * (tasks, statuses, phases, labels, custom columns) without an HTTP request.
 * Verifies active team membership, resolves role and plan from the database,
 * enforces template access, free-plan limit, duplicate name, plan-gated
 * budget/rate card, and client ownership, and cleans up partial projects on failure.
 */
export async function createProjectFromCustomTemplate(
  input: CreateProjectFromCustomTemplateInput
): Promise<CreateProjectFromCustomTemplateResult> {
  const teamId = requireNonEmpty(input.teamId, "teamId");
  const actorUserId = requireNonEmpty(input.actorUserId, "actorUserId");
  const templateId = requireNonEmpty(input.templateId, "templateId");
  const name = requireNonEmpty(input.name, "name");

  const membershipResult = await db.query(
    `SELECT
       tm.id AS team_member_id,
       u.name AS actor_name,
       u.email AS actor_email,
       r.name AS role_name,
       COALESCE(r.owner, FALSE) AS is_owner,
       COALESCE(r.admin_role, FALSE) AS is_admin,
       t.user_id AS owner_id,
       o.id AS organization_id
     FROM team_members tm
     INNER JOIN teams t ON t.id = tm.team_id
     LEFT JOIN organizations o ON o.user_id = t.user_id
     LEFT JOIN users u ON u.id = tm.user_id
     LEFT JOIN roles r ON r.id = tm.role_id
     WHERE tm.team_id = $1::UUID
       AND tm.user_id = $2::UUID
       AND tm.active IS TRUE
     LIMIT 1;`,
    [teamId, actorUserId]
  );

  const actor = membershipResult.rows[0] as ActorMembershipRow | undefined;
  if (!actor) {
    throw new CustomTemplateImportError(
      "FORBIDDEN",
      "Actor is not an active member of this team.",
      403
    );
  }

  const isTeamAdmin = hasTeamAdminPrivileges({
    owner: Boolean(actor.is_owner),
    role_name: actor.role_name ?? undefined,
    is_admin: Boolean(actor.is_admin),
  } as IPassportSession);

  const isSelfHosted = isSelfHostedDeployment();
  const subscriptionData = isSelfHosted
    ? null
    : await checkTeamSubscriptionStatus(teamId);
  const hasBusinessAccess = isSelfHosted
    ? true
    : canUseFeature(subscriptionData, "finance_module");

  const result = await ProjectTemplatesController.runCustomTemplateImport(
    {
      teamId,
      userId: actorUserId,
      teamMemberId: actor.team_member_id,
      organizationId: actor.organization_id,
      actorName: actor.actor_name,
      actorEmail: actor.actor_email,
      isTeamAdmin,
      hasBusinessAccess,
      freePlan: {
        isFreePlan:
          !isSelfHosted && subscriptionData?.subscription_status === "free",
        ownerId: actor.owner_id,
      },
      socket: null,
    },
    {
      templateId,
      projectName: name,
      colorCode: input.colorCode ?? null,
      startDate: input.startDate ?? null,
      clientId: input.clientId ?? null,
    }
  );

  if (!result.projectId) {
    throw new CustomTemplateImportError(
      "TEMPLATE_NOT_FOUND",
      "Template not found.",
      404
    );
  }

  return {
    projectId: result.projectId,
    skips: result.skips,
  };
}
