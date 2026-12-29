import db from "../../config/db";
import { IPassportSession } from "../../interfaces/passport-session";
import { canUseFeature } from "../../shared/entitlements/gates";
import { resolveReportApproval } from "./approved-time.service";
import { isApproverOfAnyone, isOwnerOrAdminInOrg, isTeamLeadWithReports } from "./approvers.service";
import { isGuestEverywhere } from "./week.service";
import { getTimesheetMemberSettings, getTimesheetSettings, Queryable } from "./timesheet-settings.service";

export interface TimesheetCapabilities {
  hasTimesheet: boolean;
  isApprover: boolean;
  canManageApprovers: boolean;
  isOrgAdmin: boolean;
  /** True when the plan does not include approvals (the approval routes answer 403). */
  approvalsLocked: boolean;
  /** Why there is no timesheet. Present only when hasTimesheet is false. */
  reason?: NoTimesheetWhy | "no_organization";
  /**
   * Present only while reports count approved time only, so screens that still show every log can
   * say so.
   */
  reportsApprovedOnly?: true;
}

export type NoTimesheetWhy = "disabled" | "exempt" | "guest";

/**
 * Why a person has no timesheet, or null when they have one. Reads only: it never creates a row, so it
 * is safe for "is this on?" checks.
 */
export async function getNoTimesheetReason(
  userId: string,
  orgId: string,
  client: Queryable = db
): Promise<NoTimesheetWhy | null> {
  const settings = await getTimesheetSettings(orgId, client);
  if (!settings.enabled) return "disabled";
  if ((await getTimesheetMemberSettings(orgId, userId, client)).exempt) return "exempt";
  if (await isGuestEverywhere(client, userId, orgId)) return "guest";
  return null;
}

/** GET /me/capabilities. 200 with hasTimesheet false when the feature is off for this person. */
export async function getCapabilities(
  user: IPassportSession,
  client: Queryable = db
): Promise<TimesheetCapabilities> {
  const userId = user.id as string;
  const orgId = user.organization_id as string;
  const approvalsLocked = !canUseFeature(user, "timesheet_approvals");

  const nothing = { hasTimesheet: false, isApprover: false, canManageApprovers: false, isOrgAdmin: false, approvalsLocked };
  if (!orgId) return { ...nothing, reason: "no_organization" };

  const reason = await getNoTimesheetReason(userId, orgId, client);
  if (reason === "disabled") return { ...nothing, reason };

  const [approval, isOrgAdmin, isApprover, isLeadWithReports] = await Promise.all([
    resolveReportApproval({ user }, client),
    isOwnerOrAdminInOrg(userId, orgId, client),
    isApproverOfAnyone(userId, orgId, client),
    isTeamLeadWithReports(userId, orgId, client),
  ]);
  return {
    hasTimesheet: reason === null,
    isApprover,
    // PRD FR-14: the mandatory approver (a Team Lead with reports) or an admin manages optional approvers.
    canManageApprovers: isOrgAdmin || isLeadWithReports,
    isOrgAdmin,
    approvalsLocked,
    ...(reason ? { reason } : {}),
    ...(approval.meta ? { reportsApprovedOnly: true as const } : {}),
  };
}
