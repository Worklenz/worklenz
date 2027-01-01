import { deletePersonalRoadmapViewsInTeam } from "../shared/roadmap-layouts";
import { planLiftsLtdMemberLimit } from "../shared/entitlements/gates";
import { revokeConnectionsForTeamMember, revokeConnectionsForUserInTeam } from "../mcp/connections";
import moment from "moment";
import Excel from "exceljs";
import crypto from "crypto";

import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import { ServerResponse } from "../models/server-response";
import { SqlHelper } from "../shared/sql-helpers";
import { sendInvitationEmail } from "../shared/email-templates";
import { IO } from "../shared/io";
import { SocketEvents } from "../socket.io/events";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { formatDuration, getColor, log_error, sanitizePlainText } from "../shared/utils";
import {
  statusExclude,
  TEAM_MEMBER_TREE_MAP_COLOR_ALPHA,
  TRIAL_MEMBER_LIMIT,
  BUSINESS_PLAN_LIMIT,
  APPSUMO_PLAN_LIMIT,
  LOG_I18N_KEYS,
} from "../shared/constants";
import { checkTeamSubscriptionStatus, getFreePlanSettings } from "../shared/paddle-utils";
import { updateUsers } from "../shared/paddle-requests";
import { getPerUserCustomSeats, getTeamMemberSeatLimit, hasPendingCheckoutSeats, shouldEnforceSeatLimit } from "../shared/subscription-limits";
import { withTeamSeatLock } from "../shared/team-seat-lock";
import { getReactivationSeatIncrement, hasCountedSeat } from "../shared/seat-identity";
import { isSelfHostedLicense } from "../shared/deployment-mode";
import {
  canAssignRole,
  canManageTargetRole,
  canManageTeamMembers,
  getManageUsersAssignableRoles,
  getTeamMemberRoleName,
  hasTeamAdminPrivileges,
  isSelfTeamMember,
  normalizeTeamRoleName,
  TEAM_ROLE_NAMES,
} from "../shared/team-permissions";
import { hasTeamMemberManagementAccess } from "../shared/organization-permissions";
import { canManageTeamMemberViaProjectPermission } from "../shared/project-access";
import { isValidUuid } from "../shared/validation-helpers";
import { buildTeamMemberListFilters } from "../shared/team-member-list-filters";
import { NotificationsService } from "../services/notifications/notifications.service";
import {
  clearPmAccessForTeamMember,
  listPmProjectsForTeamMember,
  notifyClearedPmRows,
} from "../shared/pm-lifecycle";
import { ActivityLoggingService } from "../services/activity-logging.service";
import {
  actorFromSessionUser,
  logAuditEvent,
  resolveOrganizationIdForUserId,
} from "../services/audit-log.service";
import {
  captureTeamMember,
  logTeamEvent,
  logTeamMemberChanges,
  logTeamMemberEvent,
} from "../services/team-member-audit.service";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";

/**
 * Running timers must not outlive membership: the socket guard rejects stop/discard for inactive
 * members, and a reactivated member's timer would otherwise count the revoked period.
 * Discards (does not log) the member's timers on tasks in their team.
 */
interface IDiscardedTimers {
  userId: string;
  taskIds: string[];
}

async function discardTimersForTeamMember(
  teamMemberId: string,
  client: { query: (q: string, v: unknown[]) => Promise<{ rows: Array<{ task_id: string; user_id: string }> }> }
): Promise<IDiscardedTimers> {
  const result = await client.query(
    `DELETE FROM task_timers tt
      USING team_members tm, tasks t, projects p
      WHERE tm.id = $1
        AND tt.user_id = tm.user_id
        AND t.id = tt.task_id
        AND p.id = t.project_id
        AND p.team_id = tm.team_id
      RETURNING tt.task_id, tt.user_id;`,
    [teamMemberId]
  );
  return { userId: result.rows[0]?.user_id ?? "", taskIds: result.rows.map(r => r.task_id) };
}

/**
 * Tells the member's open clients their timers were discarded so the UI stops ticking.
 * Call only after the transaction that deleted the timers has committed.
 */
function notifyDiscardedTimers(discarded: IDiscardedTimers) {
  if (!discarded.userId) return;
  for (const taskId of discarded.taskIds) {
    // The user room reaches every open tab; users.socket_id only holds the latest one.
    IO.emitToRoom(`user:${discarded.userId}`, SocketEvents.TASK_TIMER_STOP, {
      id: taskId,
      task_id: taskId,
      discarded: true,
    });
  }
}

export default class TeamMembersController extends WorklenzControllerBase {
  private static async isSelfMemberInTeam(
    userId?: string,
    teamId?: string,
    teamMemberId?: string,
  ): Promise<boolean> {
    if (!userId || !teamId || !teamMemberId) return false;
    try {
      const q = `
        SELECT EXISTS(
          SELECT 1 FROM team_members
          WHERE id = $1::UUID AND user_id = $2::UUID AND team_id = $3::UUID
        ) AS is_self;
      `;
      const result = await db.query(q, [teamMemberId, userId, teamId]);
      return result?.rows?.[0]?.is_self || false;
    } catch {
      return false;
    }
  }

  /**
   * Owner/Admin role hierarchy, or Manage users limited to Team Lead and Member.
   */
  private static async hasRoleAssignmentAccess(
    req: IWorkLenzRequest,
    roleName: string,
  ): Promise<boolean> {
    if (canAssignRole(req.user, roleName)) {
      return true;
    }

    if (!getManageUsersAssignableRoles().includes(normalizeTeamRoleName(roleName))) {
      return false;
    }

    return hasTeamMemberManagementAccess(req.user);
  }

  private static async ensureAssignableRole(
    req: IWorkLenzRequest,
    roleName?: string | null,
    teamMemberId?: string,
    currentRoleName?: string | null,
  ): Promise<IWorkLenzResponse | null> {
    if (!roleName) {
      return null;
    }

    const isSelf =
      isSelfTeamMember(req.user, teamMemberId) ||
      (await this.isSelfMemberInTeam(req.user?.id, req.user?.team_id, teamMemberId));

    // Allow team owner to maintain their own role (Owner)
    if (
      req.user?.owner &&
      roleName === TEAM_ROLE_NAMES.OWNER &&
      teamMemberId &&
      isSelf
    ) {
      return null; // Allow owner to keep their own role
    }

    // Allow keeping the target's existing role (self-edit or Manage members profile edit)
    if (teamMemberId && req.user?.team_id) {
      const existingRole = currentRoleName || (await getTeamMemberRoleName(teamMemberId, req.user.team_id));
      if (
        existingRole &&
        normalizeTeamRoleName(roleName) === normalizeTeamRoleName(existingRole)
      ) {
        return null;
      }
    }

    if (!(await this.hasRoleAssignmentAccess(req, roleName))) {
      return new ServerResponse(
        false,
        null,
        "You are not authorized to assign this role.",
      ) as unknown as IWorkLenzResponse;
    }

    return null;
  }

  private static async ensureManageableTarget(
    req: IWorkLenzRequest,
    teamMemberId?: string,
    options?: { allowSelf?: boolean },
  ): Promise<IWorkLenzResponse | null> {
    if (!teamMemberId || !req.user?.team_id) {
      return new ServerResponse(
        false,
        null,
        "Required fields are missing.",
      ) as unknown as IWorkLenzResponse;
    }

    const targetRoleName = await getTeamMemberRoleName(teamMemberId, req.user.team_id);

    if (!targetRoleName) {
      return new ServerResponse(false, null, "Team member not found.") as unknown as IWorkLenzResponse;
    }

    const isSelf =
      isSelfTeamMember(req.user, teamMemberId) ||
      (await this.isSelfMemberInTeam(req.user?.id, req.user?.team_id, teamMemberId));

    // If team owner is viewing/managing their own details, allow it
    if (req.user?.owner && isSelf) {
      return null;
    }

    // Allow self-view and self-update when allowSelf is enabled
    if (options?.allowSelf && isSelf) {
      return null;
    }

    const canManageViaRole = canManageTargetRole(req.user, targetRoleName);
    const assignableTarget = getManageUsersAssignableRoles().includes(
      normalizeTeamRoleName(targetRoleName)
    );
    const canManageViaPermission =
      !canManageViaRole &&
      assignableTarget &&
      (await hasTeamMemberManagementAccess(req.user));

    const projectIdCandidate =
      (req.query?.project_id as string | undefined) ||
      (req.query?.current_project_id as string | undefined) ||
      (req.body?.project_id as string | undefined);
    const projectId =
      projectIdCandidate && isValidUuid(projectIdCandidate) ? projectIdCandidate : undefined;
    const canManageViaProject =
      !canManageViaRole &&
      !canManageViaPermission &&
      assignableTarget &&
      (await canManageTeamMemberViaProjectPermission(req.user, projectId, teamMemberId));

    if (!canManageViaRole && !canManageViaPermission && !canManageViaProject) {
      return new ServerResponse(
        false,
        null,
        "You are not authorized to manage this team member.",
      ) as unknown as IWorkLenzResponse;
    }

    return null;
  }

  /**
   * Seats an invite would add: distinct, trimmed, lowercased emails that do not already hold a
   * counted seat under the owner. Addresses already in the target team add none (create_team_member
   * skips them); an address that is only a guest elsewhere still takes a seat.
   */
  private static async countNewSeatIdentities(
    ownerId: string | undefined,
    teamId: string,
    emails: unknown,
  ): Promise<number> {
    if (!Array.isArray(emails) || !emails.length) return 1;
    const distinct = [...new Set(emails.map(e => String(e ?? "").trim().toLowerCase()).filter(Boolean))];
    if (!ownerId) return distinct.length || 1;
    let count = 0;
    for (const email of distinct) {
      const inTargetTeam = await db.query(
        `SELECT 1 FROM team_member_info_view WHERE team_id = $1::UUID AND LOWER(email) = $2 LIMIT 1;`,
        [teamId, email],
      );
      if (inTargetTeam.rowCount) continue;
      if (!(await hasCountedSeat(ownerId, email))) count++;
    }
    return count;
  }

  /** Returns the seat-limit payload when a FREE-plan action would add seats past its limit. */
  private static async getFreePlanSeatLimitError(
    subscriptionData: {
      subscription_type?: string | null;
      current_count?: string | number | null;
      team_member_limit_override?: boolean | null;
    },
    incrementBy: number,
  ) {
    if (
      subscriptionData.subscription_type !== "FREE" ||
      subscriptionData.team_member_limit_override === true ||
      incrementBy <= 0
    ) {
      return null;
    }

    const freePlanSettings = await getFreePlanSettings();
    const freePlanLimit = parseInt(String(freePlanSettings?.team_member_limit ?? "0"), 10) || 0;
    const currentFreeMembers = parseInt(String(subscriptionData.current_count ?? "0"), 10) || 0;

    if (freePlanLimit <= 0 || currentFreeMembers + incrementBy <= freePlanLimit) {
      return null;
    }

    return {
      error_code: "SEAT_LIMIT_EXCEEDED",
      seats_enough: false,
      current_members: currentFreeMembers,
      plan_seat_limit: freePlanLimit,
      business_plan_limit: BUSINESS_PLAN_LIMIT,
      is_appsumo_user: false,
      subscription_type: subscriptionData.subscription_type,
      current_seat_amount: freePlanLimit,
    };
  }

  public static async checkIfUserAlreadyExists(
    owner_id: string,
    email: string,
  ) {
    if (!owner_id) throw new Error("Owner not found.");

    const q = `SELECT EXISTS(SELECT tmi.team_member_id
              FROM team_member_info_view AS tmi
                       JOIN teams AS t ON tmi.team_id = t.id
              WHERE LOWER(tmi.email) = LOWER($1::TEXT)
                AND tmi.active = true
                AND t.user_id = $2::UUID);`;
    const result = await db.query(q, [email, owner_id]);

    const [data] = result.rows;
    return data.exists;
  }

  /** Returns true when the email is already a member (or has a pending invite) in this team. */
  public static async checkIfEmailInTeam(
    team_id: string,
    email: string,
  ): Promise<boolean> {
    const q = `SELECT EXISTS(SELECT 1
                             FROM team_member_info_view
                             WHERE team_id = $1::UUID
                               AND LOWER(email) = LOWER($2::TEXT));`;
    const result = await db.query(q, [team_id, email]);
    return result.rows[0]?.exists === true;
  }

  public static async checkIfUserActiveInOtherTeams(
    owner_id: string,
    email: string,
  ) {
    if (!owner_id) throw new Error("Owner not found.");

    const q = `SELECT EXISTS(SELECT tmi.team_member_id
              FROM team_member_info_view AS tmi
                       JOIN teams AS t ON tmi.team_id = t.id
                       JOIN team_members AS tm ON tmi.team_member_id = tm.id
              WHERE tmi.email = $1::TEXT
              AND t.user_id = $2::UUID AND tm.active = true);`;
    const result = await db.query(q, [email, owner_id]);

    const [data] = result.rows;
    return data.exists;
  }

  public static async createOrInviteMembers<T>(
    body: T,
    user: IPassportSession,
  ): Promise<
    Array<{
      name?: string;
      email?: string;
      is_new?: string;
      team_member_id?: string;
      team_member_user_id?: string;
    }>
  > {
    const q = `SELECT create_team_member($1) AS new_members;`;
    const result = await db.query(q, [JSON.stringify(body)]);

    const [data] = result.rows;
    const newMembers = data?.new_members || [];
    const departmentId = (body as any)?.department_id || null;

    if (departmentId && Array.isArray(newMembers) && newMembers.length > 0) {
      const memberIds = newMembers
        .map((member: any) => member.team_member_id)
        .filter((id: string | undefined) => !!id);

      if (memberIds.length > 0) {
        const { clause, params } = SqlHelper.buildInClause(memberIds, 2);
        const assignDepartmentQuery = `
          UPDATE team_members
          SET department_id = $1::UUID
          WHERE id IN (${clause});
        `;
        await db.query(assignDepartmentQuery, [departmentId, ...params]);
      }
    }

    const practiceId = (body as any)?.practice_id || null;

    if (practiceId && Array.isArray(newMembers) && newMembers.length > 0) {
      const memberIds = newMembers
        .map((member: any) => member.team_member_id)
        .filter((id: string | undefined) => !!id);

      if (memberIds.length > 0) {
        const { clause, params } = SqlHelper.buildInClause(memberIds, 2);
        const assignPracticeQuery = `
          UPDATE team_members
          SET practice_id = $1::UUID
          WHERE id IN (${clause});
        `;
        await db.query(assignPracticeQuery, [practiceId, ...params]);
      }
    }

    const projectId = (body as any)?.project_id;

    NotificationsService.sendTeamMembersInvitations(
      newMembers,
      user,
      projectId || "",
    );

    // one audit entry per invited email. This is the single shared
    // invite-processing function used by both the self-hosted and cloud/Paddle paths in
    // create() above, so instrumenting here (rather than in create()) covers both without
    // duplicating the call.
    if (user.organization_id) {
      for (const member of newMembers) {
        logAuditEvent({
          organizationId: user.organization_id,
          teamId: user.team_id || null,
          actor: actorFromSessionUser(user),
          eventType: AUDIT_EVENT_TYPE.MEMBER_INVITED.id,
          description: `Invited ${member.name || member.email || "a new member"} to ${user.team_name || "the team"}`,
        });
      }
    }

    return newMembers;
  }

  @HandleExceptions({
    raisedExceptions: {
      ERROR_EMAIL_INVITATION_EXISTS: `Team member with email "{0}" already exists.`,
      ERROR_TRIAL_MEMBER_LIMIT_EXCEEDED:
        "Trial users cannot exceed {0} team members. Please upgrade to add more members.",
    },
  })
  public static async create(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    req.body.team_id = req.user?.team_id || null;

    // The seat check and the member insert run under the owner's seat lock so concurrent
    // invites cannot both take the last seat.
    return withTeamSeatLock(req.body.team_id ?? "", async () => {

    const requestedRoleName =
      req.body.role_name ||
      (req.body.is_admin ? TEAM_ROLE_NAMES.ADMIN : TEAM_ROLE_NAMES.MEMBER);
    const roleAssignmentError = await this.ensureAssignableRole(
      req,
      requestedRoleName,
    );

    if (roleAssignmentError) {
      return res.status(200).send(roleAssignmentError);
    }

    if (!req.user?.team_id) {
      return res
        .status(200)
        .send(new ServerResponse(false, "Required fields are missing."));
    }

    // Normalize (trim/lowercase), drop blanks and in-request duplicates, then skip
    // addresses that are already members or have a pending invite in this team.
    const requestedEmails: string[] = Array.isArray(req.body.emails)
      ? req.body.emails
      : [];
    const uniqueEmails = [
      ...new Set(
        requestedEmails
          .map((email) => String(email ?? "").trim().toLowerCase())
          .filter((email) => email.length > 0),
      ),
    ];
    const teamId = req.user.team_id;
    const memberFlags = await Promise.all(
      uniqueEmails.map((email) => this.checkIfEmailInTeam(teamId, email)),
    );
    const newEmails = uniqueEmails.filter((_, index) => !memberFlags[index]);

    if (newEmails.length === 0) {
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            uniqueEmails.length > 0
              ? "All of these email addresses are already team members or have a pending invitation."
              : "Required fields are missing.",
          ),
        );
    }
    req.body.emails = newEmails;

    /**
     * Checks the subscription status of the team.
     * @type {Object} subscriptionData - Object containing subscription information
     */
    const subscriptionData = await checkTeamSubscriptionStatus(
      req.user?.team_id,
    );

    let incrementBy = 0;

    // Handle self-hosted subscriptions differently
    if (isSelfHostedLicense(subscriptionData)) {
      // Check if users exist and add them if they don't
      await Promise.all(
        req.body.emails.map(async (email: string) => {
          const trimmedEmail = email.trim();
          const userExists = await this.checkIfUserAlreadyExists(
            req.user?.owner_id as string,
            trimmedEmail,
          );
          if (!userExists) {
            incrementBy = incrementBy + 1;
          }
        }),
      );

      // Create or invite new members
      const newMembers = await this.createOrInviteMembers(req.body, req.user);
      return res
        .status(200)
        .send(
          new ServerResponse(
            true,
            newMembers,
            `Your teammates will get an email that gives them access to your team.`,
          ).withTitle("Invitations sent"),
        );
    }

    /**
     * Iterates through each email in the request body and checks if the user already exists.
     * If the user doesn't exist, increments the counter.
     * @param {string} email - Email address to check
     */
    await Promise.all(
      req.body.emails.map(async (email: string) => {
        const trimmedEmail = email.trim();

        const alreadyCounted = await hasCountedSeat(
          req.user?.owner_id as string,
          trimmedEmail,
        );

        if (!alreadyCounted) {
          incrementBy = incrementBy + 1;
        }
      }),
    );

    /**
     * Checks subscription details and updates the user count if applicable.
     * Sends a response if there is an issue with the subscription.
     */
    // Skip all limit checks if team_member_limit_override is enabled
    if (subscriptionData.team_member_limit_override !== true) {
      // Check Business plan limits first - Business plans override AppSumo lifetime limits
      if (
        shouldEnforceSeatLimit(subscriptionData)
      ) {
        const updatedCount =
          parseInt(subscriptionData.current_count) + incrementBy;
        const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
        const requiredSeats = updatedCount - effectiveUserLimit;
        if (updatedCount > effectiveUserLimit) {
          // Check if this is an AppSumo user for specialized modal
          const isAppSumoUser = subscriptionData.is_ltd === true;

          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            required_count: requiredSeats,
            current_members: parseInt(subscriptionData.current_count),
            plan_seat_limit: effectiveUserLimit,
            business_plan_limit: APPSUMO_PLAN_LIMIT,
            is_appsumo_user: isAppSumoUser,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: effectiveUserLimit,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // isAppSumoUser
                //   ? `Your AppSumo plan includes ${effectiveUserLimit} members. Upgrade to Business for ${APPSUMO_PLAN_LIMIT} members invite someone new, or deactivate an inactive member to.`
                //   : "Insufficient seats available. Please upgrade your subscription to add more team members.",
              ),
            );
        }
      }

      /**
       * Checks various conditions to determine if the maximum number of lifetime users is exceeded.
       * Only applies to users who are still on AppSumo lifetime deals (not upgraded to Business plans)
       * Business plans (via ANNUAL_BUSINESS subscription type OR plan_name containing "business") override LTD limits
       */
      const isBusinessPlan = planLiftsLtdMemberLimit(subscriptionData);

      if (
        incrementBy > 0 &&
        subscriptionData.is_ltd &&
        subscriptionData.current_count &&
        !isBusinessPlan &&
        parseInt(subscriptionData.current_count) + req.body.emails.length >
        parseInt(subscriptionData.ltd_users)
      ) {
        const ltdLimit = parseInt(subscriptionData.ltd_users);
        const obj = {
          error_code: 'SEAT_LIMIT_EXCEEDED',
          seats_enough: false,
          current_members: parseInt(subscriptionData.current_count),
          plan_seat_limit: ltdLimit,
          business_plan_limit: APPSUMO_PLAN_LIMIT,
          is_appsumo_user: true,
          subscription_type: subscriptionData.subscription_type,
          current_seat_amount: ltdLimit,
        };
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              obj,
              // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`,
            ),
          );
      }

      if (
        subscriptionData.is_ltd &&
        subscriptionData.current_count &&
        !isBusinessPlan &&
        parseInt(subscriptionData.current_count) + incrementBy >
        parseInt(subscriptionData.ltd_users)
      ) {
        const ltdLimit = parseInt(subscriptionData.ltd_users);
        const obj = {
          error_code: 'SEAT_LIMIT_EXCEEDED',
          seats_enough: false,
          current_members: parseInt(subscriptionData.current_count),
          plan_seat_limit: ltdLimit,
          business_plan_limit: APPSUMO_PLAN_LIMIT,
          is_appsumo_user: true,
          subscription_type: subscriptionData.subscription_type,
          current_seat_amount: ltdLimit,
        };
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              obj,
              // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`,
            ),
          );
      }

      /**
       * Checks trial user team member limit
       */
      if (subscriptionData.subscription_status === "trialing") {
        const currentTrialMembers = parseInt(subscriptionData.current_count) || 0;

        if (currentTrialMembers + incrementBy > TRIAL_MEMBER_LIMIT) {
          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            current_members: currentTrialMembers,
            plan_seat_limit: TRIAL_MEMBER_LIMIT,
            business_plan_limit: BUSINESS_PLAN_LIMIT,
            is_appsumo_user: false,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: TRIAL_MEMBER_LIMIT,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`,
              ),
            );
        }
      }

      /**
       * Checks life_time_deal (AppSumo) user team member limit based on redeemed coupon codes
       */
      if (subscriptionData.subscription_status === "life_time_deal" && subscriptionData.is_ltd) {
        const currentLtdMembers = parseInt(subscriptionData.current_count) || 0;
        const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;

        if (currentLtdMembers + incrementBy > ltdLimit) {
          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            current_members: currentLtdMembers,
            plan_seat_limit: ltdLimit,
            business_plan_limit: APPSUMO_PLAN_LIMIT,
            is_appsumo_user: true,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: ltdLimit,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`,
              ),
            );
        }
      }

      /**
       * Checks the free plan team member limit from licensing_settings.
       * Free orgs are not "active", so they skip the seat check above and
       * previously could invite unlimited members.
       */
      const freePlanError = await this.getFreePlanSeatLimitError(subscriptionData, incrementBy);
      if (freePlanError) {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              freePlanError,
            ),
          );
      }
    }

    /**
     * Checks if the subscription status is in the exclusion list.
     * Sends a response if the status is excluded.
     */
    if (statusExclude.includes(subscriptionData.subscription_status)) {
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "Unable to add user! Please check your subscription status.",
          ),
        );
    }

    /**
     * Creates or invites new members based on the request body and user information.
     * Sends a response with the result.
     */
    const newMembers = await this.createOrInviteMembers(req.body, req.user);
    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          newMembers,
          `Your teammates will get an email that gives them access to your team.`,
        ).withTitle("Invitations sent"),
      );
    });
  }

  @HandleExceptions()
  public static async get(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    // Map frontend field names to actual sortable columns.
    // We sort inside the subquery, so we must use the real column expressions, not the
    // aliases (PostgreSQL doesn't allow aliases in ORDER BY within the same SELECT).
    const teamMemberNameExpr =
      "(SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = team_members.id)";
    const teamMemberNameLowerExpr = `LOWER(${teamMemberNameExpr})`;
    const teamMemberEmailExpr =
      "(SELECT email FROM team_member_info_view WHERE team_member_info_view.team_member_id = team_members.id)";
    const teamMemberEmailLowerExpr = `LOWER(${teamMemberEmailExpr})`;
    // team_id is $1, search params start at $2 (isMemberFilter=true puts search before team_id condition).
    // Search the same name and email the list displays: they come from the view, which
    // covers pending invitees that have no users row yet.
    const { searchQuery, searchParams, sortField, sortOrder, size, offset } =
      this.toPaginationOptions(req.query, [teamMemberNameExpr, teamMemberEmailExpr], true, 2);

    const fieldMapping: Record<string, string> = {
      name: teamMemberNameLowerExpr,
      email: teamMemberEmailLowerExpr,
      job_title:
        "(SELECT name FROM job_titles WHERE id = team_members.job_title_id)",
      role_name: "(SELECT name FROM roles WHERE id = team_members.role_id)",
      // Role-level ordering: Owner (1) → Admin (2) → Team Lead (3) → everyone else (4).
      // Owner is matched via the role's owner flag and Admin via the admin_role flag
      // (the same patterns used elsewhere in this file), so those branches keep working
      // if the roles are renamed. Team Lead is matched by name first because the Team
      // Lead role is also created with admin_role = TRUE; the name literal is the only
      // way to tell it apart from the Admin role.
      // Keep these levels in sync with ROLE_LEVELS in
      // worklenz-frontend/src/pages/settings/team-members/utils/team-member-sort.ts —
      // the ELSE branch (4) is the shared fallback for unknown/custom roles.
      role_level:
        "(CASE " +
        "WHEN (SELECT owner FROM roles WHERE id = team_members.role_id) IS TRUE THEN 1 " +
        "WHEN (SELECT name FROM roles WHERE id = team_members.role_id) = 'Team Lead' THEN 3 " +
        "WHEN EXISTS(SELECT id FROM roles WHERE id = team_members.role_id AND admin_role IS TRUE) THEN 2 " +
        "ELSE 4 END)",
      projects_count:
        "(SELECT COUNT(*) FROM project_members WHERE team_member_id = team_members.id)",
      department_name:
        "(SELECT LOWER(name) FROM departments WHERE id = team_members.department_id)",
      practice_name:
        "(SELECT LOWER(name) FROM practices WHERE id = team_members.practice_id)",
      active: "active",
      is_owner:
        "(CASE WHEN user_id = (SELECT user_id FROM teams WHERE id = $1) THEN TRUE ELSE FALSE END)",
      "u.name": teamMemberNameLowerExpr,
      "u.email": teamMemberEmailLowerExpr,
    };

    // Build the ORDER BY clause. sortField may arrive as a string (column header / sort
    // control) or as an array (multi-column sort), so normalize it to a list first.
    const sortFields = Array.isArray(sortField) ? sortField : [sortField];

    // Map every requested field to its SQL expression, appending the direction to each
    // one. (Attaching the direction per expression instead of once after the whole list
    // keeps the JOIN well-formed when a mapped value contains more than one expression.)
    // Only known fields are honoured - an unmapped/blank field is dropped here and the
    // safe default below takes over, so a raw query param can never reach ORDER BY.
    // Members without a department or practice go last in either direction.
    const nullsLastFields = ["department_name", "practice_name"];
    const orderByParts = sortFields
      .filter((field) => Boolean(fieldMapping[field as string]))
      .map((field) => {
        const nulls = nullsLastFields.includes(field as string) ? " NULLS LAST" : "";
        return `${fieldMapping[field as string]} ${sortOrder}${nulls}`;
      });

    // A role-level sort groups by level in the requested direction and then keeps names
    // alphabetical inside each group. The tiebreaker is pinned to ASC on purpose: it
    // mirrors the frontend re-sort (sortTeamMembersByRole) applied after inline
    // role/name edits, so those edits never jump rows between groups.
    // Department and practice sorts use the same tiebreaker.
    if (sortFields.some((field) => ["role_level", ...nullsLastFields].includes(field as string))) {
      orderByParts.push(`${teamMemberNameLowerExpr} ASC`);
    }

    // Defensive: never emit an empty ORDER BY clause (e.g. an empty sortField array).
    const mappedSortField =
      orderByParts.length > 0
        ? orderByParts.join(", ")
        : `${teamMemberNameLowerExpr} ${sortOrder}`;

    const paginate =
      req.query.all !== "true" ? `LIMIT ${size} OFFSET ${offset}` : "";

    const filters = buildTeamMemberListFilters(
      req.query,
      fieldMapping.role_level,
      2 + searchParams.length,
    );

    const q = `
      SELECT COUNT(*) AS total,
             (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
              FROM (SELECT team_members.id,
                           (SELECT name
                            FROM team_member_info_view
                            WHERE team_member_info_view.team_member_id = team_members.id) AS name,
                           u.avatar_url,
                           (u.socket_id IS NOT NULL) AS is_online,
                           (SELECT COUNT(*)
                            FROM project_members
                            WHERE team_member_id = team_members.id) AS projects_count,
                           (SELECT name FROM job_titles WHERE id = team_members.job_title_id) AS job_title,
                           team_members.department_id,
                           (SELECT name FROM departments WHERE id = team_members.department_id) AS department_name,
                           team_members.practice_id,
                           (SELECT name FROM practices WHERE id = team_members.practice_id) AS practice_name,
                           (SELECT name FROM roles WHERE id = team_members.role_id) AS role_name,
                           ${fieldMapping.role_level} AS role_level,
                           EXISTS(SELECT id
                                  FROM roles
                                  WHERE id = team_members.role_id
                                    AND admin_role IS TRUE) AS is_admin,
                           (CASE
                              WHEN user_id = (SELECT user_id FROM teams WHERE id = $1) THEN TRUE
                              ELSE FALSE END) AS is_owner,
                           (SELECT email
                            FROM team_member_info_view
                            WHERE team_member_info_view.team_member_id = team_members.id) AS email,
                           EXISTS(SELECT email
                                  FROM email_invitations
                                  WHERE team_member_id = team_members.id
                                    AND email_invitations.team_id = team_members.team_id) AS pending_invitation,
                           team_members.reports_to_member_id,
                           (SELECT name FROM team_member_info_view
                            WHERE team_member_info_view.team_member_id = team_members.reports_to_member_id) AS current_team_lead_name,
                            active,
                            COALESCE(team_members.can_create_projects_from_templates, FALSE)
                              AS can_create_projects_from_templates
                    FROM team_members
                           LEFT JOIN users u ON team_members.user_id = u.id
                    WHERE ${searchQuery} team_id = $1 ${filters.sql}
                      AND NOT EXISTS(
                            SELECT 1
                            FROM project_members pm_guest
                            WHERE pm_guest.team_member_id = team_members.id
                              AND pm_guest.project_access_level_id = (
                                  SELECT id FROM project_access_levels WHERE key = 'GUEST'
                              )
                              AND NOT EXISTS(
                                  SELECT 1
                                  FROM project_members pm_non_guest
                                  WHERE pm_non_guest.team_member_id = team_members.id
                                    AND pm_non_guest.project_access_level_id != (
                                        SELECT id FROM project_access_levels WHERE key = 'GUEST'
                                    )
                              )
                        )
                    ORDER BY ${mappedSortField} ${paginate}) t) AS data
      FROM team_members
             LEFT JOIN users u ON team_members.user_id = u.id
      WHERE ${searchQuery} team_id = $1 ${filters.sql}
        AND NOT EXISTS(
              SELECT 1
              FROM project_members pm_guest
              WHERE pm_guest.team_member_id = team_members.id
                AND pm_guest.project_access_level_id = (
                    SELECT id FROM project_access_levels WHERE key = 'GUEST'
                )
                AND NOT EXISTS(
                    SELECT 1
                    FROM project_members pm_non_guest
                    WHERE pm_non_guest.team_member_id = team_members.id
                      AND pm_non_guest.project_access_level_id != (
                          SELECT id FROM project_access_levels WHERE key = 'GUEST'
                      )
                )
        )
    `;
    const result = await db.query(q, [
      req.user?.team_id || null,
      ...searchParams,
      ...filters.params,
    ]);
    const [members] = result.rows;

    members.data?.map((a: any) => {
      a.color_code = getColor(a.name);
      return a;
    });

    return res
      .status(200)
      .send(
        new ServerResponse(true, members || this.paginatedDatasetDefaultStruct),
      );
  }

  @HandleExceptions()
  public static async getAllMembers(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `SELECT get_team_members($1, $2) AS members;`;
    const result = await db.query(q, [
      req.user?.team_id || null,
      req.query.project || null,
    ]);

    const [data] = result.rows;
    const members = data?.members || [];

    for (const member of members) {
      member.color_code = getColor(member.name);
      member.usage = +member.usage;
    }

    return res.status(200).send(new ServerResponse(true, members));
  }

  @HandleExceptions()
  public static async getById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const targetManagementError = await this.ensureManageableTarget(
      req,
      req.params.id,
      { allowSelf: true },
    );

    if (targetManagementError) {
      return res.status(200).send(targetManagementError);
    }

    const q = `
      SELECT id,
            created_at,
            updated_at,
            (SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = team_members.id) AS name,
            (SELECT avatar_url FROM users WHERE id = team_members.user_id) AS avatar_url,
            EXISTS(SELECT email
                    FROM email_invitations
                    WHERE team_member_id = team_members.id
                      AND email_invitations.team_id = team_members.team_id) AS pending_invitation,
            (team_members.user_id IS NOT NULL) AS has_account,
            (SELECT name FROM job_titles WHERE id = team_members.job_title_id) AS job_title,
            team_members.department_id,
            (SELECT name FROM departments WHERE id = team_members.department_id) AS department_name,
            team_members.practice_id,
            (SELECT name FROM practices WHERE id = team_members.practice_id) AS practice_name,
            (SELECT name FROM roles WHERE id = team_members.role_id) AS role_name,
            COALESCE(
              (SELECT email FROM users WHERE id = team_members.user_id),
              (SELECT email
                FROM email_invitations
                WHERE email_invitations.team_member_id = team_members.id
                  AND email_invitations.team_id = team_members.team_id
                LIMIT 1)
              ) AS email,
            EXISTS(SELECT id FROM roles WHERE id = team_members.role_id AND admin_role IS TRUE) AS is_admin,
            reports_to_member_id,
            active,
            COALESCE(can_create_projects_from_templates, FALSE) AS can_create_projects_from_templates
      FROM team_members
      WHERE id = $1
        AND team_id = $2;
    `;
    const result = await db.query(q, [
      req.params.id,
      req.user?.team_id || null,
    ]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async getTeamMembersByProject(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
      SELECT project_members.id,
             team_member_id,
             project_access_level_id,
             (SELECT name
              FROM project_access_levels
              WHERE id = project_access_level_id) AS project_access_level_name,
             (SELECT name FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id),
             u.avatar_url,
             (SELECT team_member_info_view.email
              FROM team_member_info_view
              WHERE team_member_info_view.team_member_id = tm.id)
      FROM project_members
             INNER JOIN team_members tm ON project_members.team_member_id = tm.id
             LEFT JOIN users u ON tm.user_id = u.id
      WHERE project_id = $1
      ORDER BY project_members.created_at DESC;
    `;
    const result = await db.query(q, [req.params.id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async update(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const targetManagementError = await this.ensureManageableTarget(
      req,
      req.params.id,
      { allowSelf: true },
    );

    if (targetManagementError) {
      return res.status(200).send(targetManagementError);
    }

    const previousRoleName = await getTeamMemberRoleName(req.params.id, req.user?.team_id || "");
    const memberBefore = await captureTeamMember(req.user, req.params.id);

    const isSelf =
      isSelfTeamMember(req.user, req.params.id) ||
      (await this.isSelfMemberInTeam(req.user?.id, req.user?.team_id, req.params.id));

    const incomingRoleName =
      req.body.role_name ||
      (req.body.is_admin ? TEAM_ROLE_NAMES.ADMIN : TEAM_ROLE_NAMES.MEMBER);
    const canChangeRole = await this.hasRoleAssignmentAccess(req, incomingRoleName);

    // Self-edits and callers who cannot assign this role keep the existing role.
    if (!canChangeRole || isSelf) {
      req.body.role_name = previousRoleName;
      req.body.is_admin = previousRoleName === TEAM_ROLE_NAMES.ADMIN;
    }

    const requestedRoleName =
      req.body.role_name ||
      (req.body.is_admin ? TEAM_ROLE_NAMES.ADMIN : TEAM_ROLE_NAMES.MEMBER);
    const roleAssignmentError = await this.ensureAssignableRole(
      req,
      requestedRoleName,
      req.params.id,
      previousRoleName,
    );

    if (roleAssignmentError) {
      return res.status(200).send(roleAssignmentError);
    }

    // Only Owners/Admins may create job titles; everyone else (including
    // self-edits) can only pick one that already exists in the team.
    if (!canManageTeamMembers(req.user)) {
      const requestedJobTitle = typeof req.body.job_title === "string"
        ? req.body.job_title.trim()
        : "";
      if (requestedJobTitle) {
        const existingTitle = await db.query(
          `SELECT name FROM job_titles WHERE team_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1;`,
          [req.user?.team_id, requestedJobTitle],
        );
        if (!existingTitle.rows.length) {
          return res
            .status(200)
            .send(new ServerResponse(false, null, "Only owners and admins can create new job titles"));
        }
        req.body.job_title = existingTitle.rows[0].name;
      }
    }

    req.body.id = req.params.id;
    req.body.team_id = req.user?.team_id || null;
    req.body.is_admin = !canChangeRole || isSelf
      ? previousRoleName === TEAM_ROLE_NAMES.ADMIN
      : !!req.body.is_admin;

    const q = `SELECT update_team_member($1) AS team_member;`;
    const result = await db.query(q, [JSON.stringify(req.body)]);

    if (
      req.user?.organization_id &&
      previousRoleName &&
      previousRoleName !== requestedRoleName
    ) {
      const targetInfoResult = await db.query(
        `SELECT name, email FROM team_member_info_view WHERE team_member_id = $1`,
        [req.params.id]
      );
      const targetName = targetInfoResult.rows[0]?.name || targetInfoResult.rows[0]?.email || "a member";

      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: AUDIT_EVENT_TYPE.ROLE_CHANGED.id,
        description: `${targetName}: ${previousRoleName} → ${requestedRoleName}`,
        oldValue: previousRoleName,
        newValue: requestedRoleName,
      });
    }

    const teamId = req.user?.team_id || null;

    if (Object.prototype.hasOwnProperty.call(req.body, "department_id")) {
      const departmentId = req.body.department_id || null;
      await db.query(
        `UPDATE team_members SET department_id = $1::UUID WHERE id = $2::UUID AND team_id = $3::UUID;`,
        [departmentId, req.params.id, teamId]
      );
    }

    if (Object.prototype.hasOwnProperty.call(req.body, "practice_id")) {
      const practiceId = req.body.practice_id || null;
      await db.query(
        `UPDATE team_members SET practice_id = $1::UUID WHERE id = $2::UUID AND team_id = $3::UUID;`,
        [practiceId, req.params.id, teamId]
      );
    }

    // Phase 5 — Owner/Admin may grant create-from-templates per member (D4).
    if (
      Object.prototype.hasOwnProperty.call(
        req.body,
        "can_create_projects_from_templates"
      )
    ) {
      if (hasTeamAdminPrivileges(req.user)) {
        await db.query(
          `UPDATE team_members
           SET can_create_projects_from_templates = $1
           WHERE id = $2::UUID AND team_id = $3::UUID;`,
          [
            Boolean(req.body.can_create_projects_from_templates),
            req.params.id,
            teamId,
          ]
        );
      }
    }

    await logTeamMemberChanges(req.user, req.params.id, memberBefore);

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async updateMemberName(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { id } = req.params;
    const { name } = req.body;

    const targetManagementError = await this.ensureManageableTarget(req, id, {
      allowSelf: true,
    });

    if (targetManagementError) {
      return res.status(200).send(targetManagementError);
    }

    if (!id || !name?.trim()) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Required fields are missing."));
    }

    if (!req.user?.team_id) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Team not found."));
    }

    const trimmedName = name.trim();
    const memberBefore = await captureTeamMember(req.user, id);

    // First, resolve whether this team member has a linked user account
    // or is still a pending invitation (no user_id yet).
    // This mirrors exactly what team_member_info_view does:
    //   COALESCE(u.name, email_invitations.name)
    const resolveQ = `
      SELECT tm.user_id
      FROM team_members tm
      WHERE tm.id = $1
        AND tm.team_id = $2;
    `;
    const resolveResult = await db.query(resolveQ, [id, req.user.team_id]);

    if (resolveResult.rowCount === 0) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Team member not found."));
    }

    // eslint-disable-next-line prefer-destructuring
    const { user_id } = resolveResult.rows[0];

    if (user_id && user_id !== req.user.id) {
      // users.name is shared by every workspace the person belongs to, and an invitation links an
      // existing account before it is accepted, so only the account holder may change it.
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Only the account holder can change this name."));
    }

    if (user_id) {
      // Own account — update users.name (what the view reads via COALESCE first branch)
      const updateUserQ = `
        UPDATE users
        SET name = $1
        WHERE id = $2;
      `;
      await db.query(updateUserQ, [trimmedName, user_id]);
    } else {
      // Pending invitation — update email_invitations.name (COALESCE fallback branch)
      const updateInviteQ = `
        UPDATE email_invitations
        SET name = $1
        WHERE team_member_id = $2
          AND team_id = $3;
      `;
      await db.query(updateInviteQ, [trimmedName, id, req.user.team_id]);
    }

    await logTeamMemberChanges(req.user, id, memberBefore);

    return res
      .status(200)
      .send(new ServerResponse(true, null, "Member name updated successfully."));
  }

  @HandleExceptions()
  public static async resend_invitation(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    req.body.team_id = req.user?.team_id || null;

    const targetManagementError = await this.ensureManageableTarget(
      req,
      req.body.id,
    );

    if (targetManagementError) {
      return res.status(200).send(targetManagementError);
    }

    const q = `SELECT resend_team_invitation($1) AS invitation;`;
    const result = await db.query(q, [JSON.stringify(req.body)]);
    const [data] = result.rows;

    if (!data?.invitation || !data?.invitation.email)
      return res
        .status(200)
        .send(
          new ServerResponse(false, null, "Resend failed! Please try again."),
        );

    const member = data.invitation;

    void sendInvitationEmail(
      !member.is_new,
      req.user as IPassportSession,
      !member.is_new ? member.name : member.team_member_id,
      member.email,
      member.team_member_user_id,
      member.name || member.email?.split("@")[0],
    ).catch(log_error);

    if (member.team_member_id) {
      NotificationsService.sendInvitation(
        req.user?.id as string,
        req.user?.name as string,
        req.user?.team_name as string,
        req.user?.team_id as string,
        member.team_member_id,
        member.team_member_user_id, // Pass the invited user's ID
      );
    }

    member.id = member.team_member_id;

    logTeamEvent(
      req.user,
      AUDIT_EVENT_TYPE.INVITATION_RESENT.id,
      `Resent the invitation to ${member.name || member.email} for ${req.user?.team_name || "the team"}`
    );

    return res
      .status(200)
      .send(new ServerResponse(true, null, "Invitation resent"));
  }

  @HandleExceptions()
  public static async deleteById(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { id } = req.params;

    const targetManagementError = await this.ensureManageableTarget(req, id);

    if (targetManagementError) {
      return res.status(200).send(targetManagementError);
    }

    // Prevent deletion of team owners
    const targetRoleName = await getTeamMemberRoleName(id, req.user?.team_id || '');
    if (targetRoleName === TEAM_ROLE_NAMES.OWNER) {
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "You are not authorized to delete the team owner.",
          ),
        );
    }

    if (!id || !req.user?.team_id)
      return res
        .status(200)
        .send(new ServerResponse(false, "Required fields are missing."));

    // Prevent self-removal using the current session identity already resolved on the request.
    const isSelfRemoval = !!req.user?.team_member_id && id === req.user.team_member_id;
    if (isSelfRemoval) {
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "You cannot remove yourself from the team.",
          ),
        );
    }

    // check subscription status
    const subscriptionData = await checkTeamSubscriptionStatus(
      req.user?.team_id,
    );
    if (statusExclude.includes(subscriptionData.subscription_status)) {
      return res
        .status(200)
        .send(
          new ServerResponse(false, "Please check your subscription status."),
        );
    }

    // captured before remove_team_member() runs so the audit
    // description below still has a readable identity for the member being removed.
    const removedMemberInfoResult = await db.query(
      `SELECT name, email, (SELECT user_id FROM team_members WHERE id = $1) AS user_id FROM team_member_info_view WHERE team_member_id = $1`,
      [id]
    );
    const removedMemberInfo = removedMemberInfoResult.rows[0];

    const q = `SELECT remove_team_member($1, $2, $3) AS member;`;

    // Phase 6: capture PM projects before cascade delete, notify viewers.
    const pmRows = await listPmProjectsForTeamMember(id);

    const client = await db.pool.connect();
    let result;
    let removedTimers: IDiscardedTimers = { userId: "", taskIds: [] };
    try {
      await client.query("BEGIN");
      // Before the membership row goes: the guard rejects timer stop/discard once the member is gone.
      removedTimers = await discardTimersForTeamMember(id, client);
      result = await client.query(q, [id, req.user?.id, req.user?.team_id]);

      // An outdated remove_team_member() definition can return normally without
      // deleting the row, so confirm the removal before reporting success.
      const remaining = await client.query(
        `SELECT 1 FROM team_members WHERE id = $1 AND team_id = $2;`,
        [id, req.user?.team_id],
      );
      if (remaining.rowCount) {
        await client.query("ROLLBACK");
        return res
          .status(200)
          .send(
            new ServerResponse(false, null, "Failed to remove the team member. Please try again."),
          );
      }

      // After the removal, so a tab being created right now is either refused or caught here.
      await deletePersonalRoadmapViewsInTeam(removedMemberInfo?.user_id, req.user.team_id, client);

      if (removedMemberInfo?.user_id && req.user?.team_id) {
        await revokeConnectionsForUserInTeam(removedMemberInfo.user_id, req.user.team_id, req.user.id, client);
      }

      await client.query("COMMIT");
      notifyDiscardedTimers(removedTimers);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const [data] = result.rows;

    if (req.user?.organization_id) {
      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: AUDIT_EVENT_TYPE.MEMBER_REMOVED.id,
        description: `Removed ${removedMemberInfo?.name || removedMemberInfo?.email || "a member"} from ${req.user.team_name || "the team"}`,
      });
    }

    if (pmRows.length) {
      for (const row of pmRows) {
        await ActivityLoggingService.logProjectActivity({
          teamId: row.team_id || req.user?.team_id || "",
          projectId: row.project_id,
          userId: req.user?.id || "",
          i18nKey: LOG_I18N_KEYS.PROJECT_MANAGER_REMOVED,
          projectName: row.project_name || undefined,
        });
      }
      notifyClearedPmRows(pmRows, "member_removed");
    }

    const safeName = sanitizePlainText(req.user?.name || "an administrator");
    const safeTeamName = sanitizePlainText(req.user?.team_name || "the team");
    const message = `You have been removed from <b>${safeTeamName}</b> by <b>${safeName}</b>`;

    // if (subscriptionData.status === "trialing") break;
    // if (!subscriptionData.is_credit && !subscriptionData.is_custom) {
    //   if (subscriptionData.subscription_status === "active" && subscriptionData.quantity > 0) {
    //     const obj = await getActiveTeamMemberCount(req.user?.owner_id ?? "");
    //     // const activeObj = await getActiveTeamMemberCount(req.user?.owner_id ?? "");

    //     const userActiveInOtherTeams = await this.checkIfUserActiveInOtherTeams(req.user?.owner_id as string, req.query?.email as string);

    //     if (!userActiveInOtherTeams) {
    //       const response = await updateUsers(subscriptionData.subscription_id, obj.user_count);
    //       if (!response.body.subscription_id) return res.status(200).send(new ServerResponse(false, response.message || "Please check your subscription."));
    //     }
    //   }
    // }

    const actorUserId = req.user?.id ?? null;

    NotificationsService.sendNotificationToUser(
      data.member.id,
      actorUserId,
      data.member.team,
      req.user?.team_id as string,
      message,
    );

    IO.emitByUserId(
      data.member.id,
      actorUserId,
      SocketEvents.TEAM_MEMBER_REMOVED,
      {
        teamId: req.user?.team_id,
        message,
        removedUserId: data.member.id,
      },
    );
    return res
      .status(200)
      .send(new ServerResponse(true, result.rows, "Team member deleted successfully."));
  }

  @HandleExceptions()
  public static async getOverview(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
      SELECT (SELECT name FROM projects WHERE id = project_members.project_id) AS name,
             (SELECT COUNT(*) FROM tasks_assignees WHERE project_member_id = project_members.id) AS assigned_task_count,

             (SELECT COUNT(*)
              FROM tasks_assignees
                     INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                     INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE t.archived IS FALSE
                AND project_member_id = project_members.id
                AND ts.category_id IN
                    (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE)) AS done_task_count,

             (SELECT COUNT(*)
              FROM tasks_assignees
                     INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                     INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE t.archived IS FALSE
                AND project_member_id = project_members.id
                AND ts.category_id IN
                    (SELECT id
                     FROM sys_task_status_categories
                     WHERE is_doing IS TRUE
                        OR is_todo IS TRUE)) AS pending_task_count

      FROM project_members
      WHERE team_member_id = $1;
    `;

    const result = await db.query(q, [req.params.id]);

    for (const object of result.rows) {
      object.progress =
        object.assigned_task_count > 0
          ? (
            (object.done_task_count / object.assigned_task_count) *
            100
          ).toFixed(0)
          : 0;
    }
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getOverviewChart(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
        SELECT(SELECT COUNT(*)
              FROM tasks_assignees
                        INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                        INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE t.archived IS FALSE AND project_member_id IN
                    (SELECT id FROM project_members WHERE team_member_id = $1)
                AND ts.category_id IN (SELECT id FROM sys_task_status_categories WHERE is_done IS TRUE)) AS done_count,

              (SELECT COUNT(*)
              FROM tasks_assignees
                        INNER JOIN tasks t ON tasks_assignees.task_id = t.id
                        INNER JOIN task_statuses ts ON t.status_id = ts.id
              WHERE t.archived IS FALSE AND project_member_id IN
                    (SELECT id FROM project_members WHERE team_member_id = $1)
                AND ts.category_id IN
                    (SELECT id FROM sys_task_status_categories WHERE is_doing IS TRUE OR is_todo IS TRUE)) AS pending_count;
      `;
    const result = await db.query(q, [req.params.id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data));
  }

  @HandleExceptions()
  public static async getTeamMembersTreeMap(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { selected, team, archived } = req.query;
    if (!req.user?.team_id || (team && team !== req.user.team_id)) {
      return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
    }
    const targetTeam = req.user.team_id;

    let q = "";

    if (selected === "time") {
      q = `SELECT ROW_TO_JSON(rec) AS team_members
           FROM (SELECT COUNT(*) AS total,
                        (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                         FROM (SELECT team_members.id,
                                      (SELECT COUNT(*)
                                       FROM project_members
                                       WHERE team_member_id = team_members.id
                                         AND CASE
                                               WHEN ($3 IS TRUE) THEN project_id IS NOT NULL
                                               ELSE project_id NOT IN (SELECT project_id
                                                                       FROM archived_projects
                                                                       WHERE archived_projects.project_id = project_members.project_id
                                                                         AND archived_projects.user_id = $2) END) AS projects_count,
                                      (SELECT SUM(time_spent)
                                       FROM task_work_log
                                       WHERE user_id = team_members.user_id
                                         AND task_id IN (SELECT id
                                                         FROM tasks
                                                         WHERE project_id IN (SELECT id
                                                                              FROM projects
                                                                              WHERE team_id = $1)
                                                           AND CASE
                                                                 WHEN ($3 IS TRUE) THEN project_id IS NOT NULL
                                                                 ELSE project_id NOT IN (SELECT project_id
                                                                                         FROM archived_projects
                                                                                         WHERE archived_projects.project_id = tasks.project_id
                                                                                           AND archived_projects.user_id = $2) END)) AS time_logged,
                                      (SELECT name
                                       FROM team_member_info_view
                                       WHERE team_member_info_view.team_member_id = team_members.id),
                                      (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                                       FROM (SELECT project_id,
                                                    (SELECT name
                                                     FROM projects
                                                     WHERE projects.id = project_members.project_id),
                                                    (SELECT SUM(time_spent)
                                                     FROM task_work_log
                                                     WHERE task_work_log.task_id IN (SELECT id
                                                                                     FROM tasks
                                                                                     WHERE tasks.project_id = project_members.project_id)
                                                       AND task_work_log.user_id IN (SELECT user_id
                                                                                     FROM team_members
                                                                                     WHERE team_member_id = team_members.id)
                                                       AND task_id IN (SELECT id
                                                                       FROM tasks
                                                                       WHERE id = task_work_log.task_id
                                                                         AND CASE
                                                                               WHEN ($3 IS TRUE)
                                                                                 THEN project_id IS NOT NULL
                                                                               ELSE project_id NOT IN (SELECT project_id
                                                                                                       FROM archived_projects
                                                                                                       WHERE archived_projects.project_id = tasks.project_id
                                                                                                         AND archived_projects.user_id = $2) END)) AS value
                                             FROM project_members
                                             WHERE team_member_id = team_members.id) t) AS projects
                               FROM team_members
                                      LEFT JOIN users u ON team_members.user_id = u.id
                               WHERE team_id = $1) t) AS data
                 FROM team_members
                        LEFT JOIN users u ON team_members.user_id = u.id
                 WHERE team_id = $1) rec;`;
    }

    if (selected === "tasks") {
      q = `SELECT ROW_TO_JSON(rec) AS team_members
           FROM (SELECT COUNT(*) AS total,
                        (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                         FROM (SELECT team_members.id,
                                      (SELECT COUNT(*)
                                       FROM project_members
                                       WHERE team_member_id = team_members.id
                                         AND CASE
                                               WHEN ($3 IS FALSE) THEN project_id IS NOT NULL
                                               ELSE project_id NOT IN (SELECT project_id
                                                                       FROM archived_projects
                                                                       WHERE archived_projects.project_id = project_members.project_id
                                                                         AND archived_projects.user_id = $2) END) AS projects_count,
                                      (SELECT COUNT(*)
                                       FROM tasks_assignees
                                       WHERE team_member_id = team_members.id
                                         AND CASE
                                               WHEN ($3 IS FALSE) THEN task_id IN (SELECT id
                                                                                   FROM tasks
                                                                                   WHERE id = tasks_assignees.task_id
                                                                                     AND project_id NOT IN
                                                                                         (SELECT project_id
                                                                                          FROM archived_projects
                                                                                          WHERE archived_projects.project_id = tasks.project_id
                                                                                            AND archived_projects.user_id = $2))
                                               ELSE task_id IS NOT NULL END) AS task_count,
                                      (SELECT name
                                       FROM team_member_info_view
                                       WHERE team_member_info_view.team_member_id = team_members.id),
                                      (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                                       FROM (SELECT project_id,
                                                    (SELECT name
                                                     FROM projects
                                                     WHERE projects.id = project_members.project_id),
                                                    (SELECT COUNT(*)
                                                     FROM tasks_assignees
                                                     WHERE project_member_id = project_members.id) AS value
                                             FROM project_members
                                             WHERE team_member_id = team_members.id
                                               AND CASE
                                                     WHEN ($3 IS FALSE) THEN project_id IS NOT NULL
                                                     ELSE project_id NOT IN (SELECT project_id
                                                                             FROM archived_projects
                                                                             WHERE archived_projects.project_id = project_members.project_id
                                                                               AND archived_projects.user_id = $2) END) t) AS projects
                               FROM team_members
                                      LEFT JOIN users u ON team_members.user_id = u.id
                               WHERE team_id = $1) t) AS DATA
                 FROM team_members
                        LEFT JOIN users u
                                  ON team_members.user_id = u.id
                 WHERE team_id = $1) rec`;
    }

    const result = await db.query(q, [targetTeam, req.user?.id, archived]);
    const [data] = result.rows;

    const obj: any[] = [];

    data.team_members.data.forEach(
      (element: {
        id: string;
        name: string;
        projects_count: number;
        task_count: number;
        projects: any[];
        time_logged: number;
      }) => {
        obj.push({
          id: element.id,
          name: element.name,
          value:
            selected === "time"
              ? element.time_logged || 1
              : element.task_count || 0,
          color: getColor(element.name) + TEAM_MEMBER_TREE_MAP_COLOR_ALPHA,
          label:
            selected === "time"
              ? formatDuration(
                moment.duration(element.time_logged || "0", "seconds"),
              )
              : `<br>${element.task_count} total tasks`,
          labelToolTip:
            selected === "time"
              ? formatDuration(
                moment.duration(element.time_logged || "0", "seconds"),
              )
              : `<b><br> - ${element.projects_count} projects <br> - ${element.task_count} total tasks</br>`,
        });
        if (element.projects.length) {
          element.projects.forEach((item) => {
            obj.push({
              id: item.project_id,
              name: item.name,
              parent: element.id,
              value: item.value || 1,
              label:
                selected === "time"
                  ? formatDuration(
                    moment.duration(item.value || "0", "seconds"),
                  )
                  : `${item.value} tasks`,
            });
          });
        }
      },
    );
    data.team_members.data = obj;

    return res.status(200).send(new ServerResponse(true, data.team_members));
  }

  @HandleExceptions()
  public static async getProjectsByTeamMember(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    if (!req.user?.team_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required"));
    }
    const memberCheck = await db.query(
      `SELECT 1 FROM team_members WHERE id = $1 AND team_id = $2;`,
      [req.params.id, req.user.team_id]
    );
    if (!memberCheck.rowCount) {
      return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
    }

    const { project, status, startDate, endDate } = req.query;

    // Use parameterized queries
    let projectsString = "";
    let statusString = "";
    let dateFilterString1 = "";
    let dateFilterString2 = "";
    let dateFilterString3 = "";
    const params: any[] = [];
    let paramOffset = 1;

    if (project && typeof project === "string") {
      const projectIds = project.split(",").filter((id) => id.trim());
      const { clause, params: projectParams } = SqlHelper.buildInClause(
        projectIds,
        paramOffset,
      );
      projectsString = `AND project_id IN (${clause})`;
      params.push(...projectParams);
      paramOffset += projectParams.length;
    }

    if (status && typeof status === "string") {
      const statusIds = status.split(",").filter((id) => id.trim());
      const { clause, params: statusParams } = SqlHelper.buildInClause(
        statusIds,
        paramOffset,
      );
      statusString = `AND status_id IN (${clause})`;
      params.push(...statusParams);
      paramOffset += statusParams.length;
    }

    if (startDate && endDate) {
      // Fix: Use parameterized dates
      dateFilterString1 = `AND twl2.created_at::DATE BETWEEN $${paramOffset}::DATE AND $${paramOffset + 1}::DATE) AS total_logged_time`;
      dateFilterString2 = `LEFT JOIN tasks t ON p.id = t.project_id LEFT JOIN task_work_log twl ON t.id = twl.task_id`;
      dateFilterString3 = `AND twl.user_id = (SELECT user_id FROM team_members WHERE id = project_members.team_member_id)
                          AND twl.created_at::DATE BETWEEN $${paramOffset}::DATE AND $${paramOffset + 1}::DATE;`;
      params.push(startDate, endDate);
      paramOffset += 2;
    }

    const q = `
        (SELECT color_code,
        name,
        (SELECT count(*)
         FROM tasks_assignees
         WHERE project_members.team_member_id = tasks_assignees.team_member_id
           AND task_id IN (SELECT id FROM tasks WHERE tasks.project_id = projects.id)) AS task_count,
        (SELECT name FROM teams WHERE teams.id = projects.team_id)                     AS team,
        (SELECT sum(time_spent)
         FROM task_work_log
         WHERE task_id IN (SELECT id
                           FROM tasks
                           WHERE tasks.project_id = projects.id
                             AND task_work_log.user_id =
                                 (SELECT user_id FROM team_members WHERE id = project_members.team_member_id)) ${dateFilterString1}) AS total_logged_time
        FROM project_members
                  LEFT JOIN projects ON project_id = projects.id
                  ${dateFilterString2}
        WHERE team_member_id = $1 ${projectsString} ${statusString} ${dateFilterString3}
        ORDER BY name)`;
    const result = await db.query(q, [req.params.id, ...params]);

    result.rows.forEach((element: { total_logged_time: string }) => {
      element.total_logged_time = formatDuration(
        moment.duration(element.total_logged_time || "0", "seconds"),
      );
    });
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async getTasksByMembers(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const q = `
      SELECT name,
             (SELECT COUNT(*)
              FROM tasks_assignees
              WHERE team_member_info_view.team_member_id = tasks_assignees.team_member_id) ::INT AS y
      FROM team_member_info_view
      WHERE team_id = $1
      ORDER BY name;`;
    const result = await db.query(q, [req.user?.team_id]);

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  public static async getTeamMemberInsightData(
    team_id: string | undefined,
    start: any,
    end: any,
    project: any,
    status: any,
    searchQuery: string,
    sortField: string,
    sortOrder: string,
    size: any,
    offset: any,
    all: any,
  ) {
    // Use parameterized queries
    let timeRangeTaskWorkLog = "";
    let projectsFilterString = "";
    let statusFilterString = "";
    const params: any[] = [team_id || null];
    let paramOffset = 2; // Start after team_id ($1)

    if (start && end) {
      // Fix: Use parameterized dates
      timeRangeTaskWorkLog = `AND EXISTS(SELECT id FROM task_work_log
        WHERE created_at::DATE BETWEEN $${paramOffset}::DATE AND $${paramOffset + 1}::DATE
        AND task_work_log.user_id = u.id)`;
      params.push(start, end);
      paramOffset += 2;
    }

    if (project && typeof project === "string") {
      // Fix: Use SqlHelper.buildInClause for safe IN clause
      const projectIds = project.split(",");
      const { clause, params: projectParams } = SqlHelper.buildInClause(
        projectIds,
        paramOffset,
      );
      projectsFilterString = `AND team_members.id IN (SELECT team_member_id FROM project_members WHERE project_id IN (${clause}))`;
      params.push(...projectParams);
      paramOffset += projectParams.length;
    }

    if (status && typeof status === "string") {
      // Fix: Use SqlHelper.buildInClause (team_id is already $1, so use paramOffset for status)
      const statusIds = status.split(",");
      const { clause: statusClause, params: statusParams } =
        SqlHelper.buildInClause(statusIds, paramOffset);
      statusFilterString = `AND team_members.id IN (SELECT team_member_id
                                FROM project_members
                                WHERE project_id IN (SELECT id
                                                     FROM projects
                                                     WHERE projects.team_id = $1
                                                       AND status_id IN (${statusClause})))`;
      params.push(...statusParams);
      paramOffset += statusParams.length;
    }

    // Fix: Use parameterized pagination
    const paginate =
      all === "false" ? `LIMIT $${paramOffset} OFFSET $${paramOffset + 1}` : "";
    if (all === "false") {
      params.push(size, offset);
    }

    const q = `
      SELECT ROW_TO_JSON(rec) AS team_members
      FROM (SELECT COUNT(*) AS total,
                   (SELECT COALESCE(ARRAY_TO_JSON(ARRAY_AGG(ROW_TO_JSON(t))), '[]'::JSON)
                    FROM (SELECT team_members.id,
                                 (SELECT name
                                  FROM team_member_info_view
                                  WHERE team_member_info_view.team_member_id = team_members.id),
                                 u.avatar_url,
                                 (u.socket_id IS NOT NULL) AS is_online,
                                 (SELECT COUNT(*)
                                  FROM project_members
                                  WHERE team_member_id = team_members.id) AS projects_count,
                                 (SELECT COUNT(*)
                                  FROM tasks_assignees
                                  WHERE team_member_id = team_members.id) AS task_count,
                                 (SELECT SUM(time_spent)
                                  FROM task_work_log
                                  WHERE task_work_log.user_id = tmiv.user_id
                                    AND task_id IN (SELECT id
                                                    FROM tasks
                                                    WHERE project_id IN (SELECT id
                                                                         FROM projects
                                                                         WHERE team_id = $1))) AS total_logged_time_seconds,
                                 (SELECT name FROM job_titles WHERE id = team_members.job_title_id) AS job_title,
                                 (SELECT name FROM roles WHERE id = team_members.role_id) AS role_name,
                                 EXISTS(SELECT id
                                        FROM roles
                                        WHERE id = team_members.role_id
                                          AND admin_role IS TRUE) AS is_admin,
                                 (CASE
                                    WHEN team_members.user_id = (SELECT user_id FROM teams WHERE id = $1) THEN TRUE
                                    ELSE FALSE END) AS is_owner,
                                 (SELECT email
                                  FROM team_member_info_view
                                  WHERE team_member_info_view.team_member_id = team_members.id),
                                 EXISTS(SELECT email
                                        FROM email_invitations
                                        WHERE team_member_id = team_members.id
                                          AND email_invitations.team_id = team_members.team_id) AS pending_invitation,
                                 (SELECT (ARRAY(SELECT NAME
                                                FROM teams
                                                WHERE id IN (SELECT team_id
                                                             FROM team_members
                                                             WHERE team_members.user_id = tmiv.user_id)))) AS member_teams
                          FROM team_members
                                 LEFT JOIN users u ON team_members.user_id = u.ID ${timeRangeTaskWorkLog}
                                 LEFT JOIN team_member_info_view tmiv ON team_members.id = tmiv.team_member_id
                          WHERE team_members.team_id = $1 ${searchQuery} ${timeRangeTaskWorkLog} ${projectsFilterString} ${statusFilterString}
                          ORDER BY ${sortField} ${sortOrder} ${paginate}) t) AS data
            FROM team_members
                   LEFT JOIN users u ON team_members.user_id = u.ID ${timeRangeTaskWorkLog}
                   LEFT JOIN team_member_info_view tmiv ON team_members.id = tmiv.team_member_id
            WHERE team_members.team_id = $1 ${searchQuery} ${timeRangeTaskWorkLog} ${projectsFilterString} ${statusFilterString}) rec;
    `;
    const result = await db.query(q, params);
    const [data] = result.rows;

    return data.team_members;
  }

  @HandleExceptions()
  public static async getTeamMemberList(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { searchQuery, sortField, sortOrder, size, offset } =
      this.toPaginationOptions(req.query, [
        "tmiv.name",
        "tmiv.email",
        "u.name",
      ]);
    const { start, end, project, status, teamId } = req.query;
    if (!req.user?.team_id || (teamId && teamId !== req.user.team_id)) {
      return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
    }

    const teamMembers = await this.getTeamMemberInsightData(
      req.user.team_id,
      start,
      end,
      project,
      status,
      searchQuery,
      sortField,
      sortOrder,
      size,
      offset,
      req.query.all,
    );

    teamMembers.data.map((a: any) => {
      a.color_code = getColor(a.name);
      a.total_logged_time = formatDuration(
        moment.duration(a.total_logged_time_seconds || "0", "seconds"),
      );
    });

    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          teamMembers || this.paginatedDatasetDefaultStruct,
        ),
      );
  }

  @HandleExceptions()
  public static async getTreeDataByMember(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { selected, id } = req.query;
    if (!req.user?.team_id) {
      return res.status(401).send(new ServerResponse(false, null, "Authentication required"));
    }
    if (!id) {
      return res.status(400).send(new ServerResponse(false, null, "Member ID is required"));
    }
    const memberCheck = await db.query(
      `SELECT 1 FROM team_members WHERE id = $1 AND team_id = $2;`,
      [id, req.user.team_id]
    );
    if (!memberCheck.rowCount) {
      return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
    }

    let valueString = `(SELECT sum(time_spent)
        FROM task_work_log
        WHERE task_work_log.task_id IN (SELECT id
                                        FROM tasks
                                        WHERE tasks.project_id = project_members.project_id)
          AND task_work_log.user_id IN (SELECT user_id
                                        FROM team_members
                                        WHERE team_member_id = team_members.id))::INT AS value`;

    if (selected === "tasks") {
      valueString = `(SELECT count(*) FROM tasks_assignees
        WHERE project_member_id = project_members.id)::INT        AS value`;
    }

    const q = `
      SELECT project_id,
             (SELECT name FROM projects WHERE projects.id = project_members.project_id),
             (SELECT color_code FROM projects WHERE projects.id = project_members.project_id) AS color,
             ${valueString}
      FROM project_members
      WHERE team_member_id = $1`;
    const result = await db.query(q, [id]);

    const obj: any[] = [];

    result.rows.forEach(
      (element: {
        project_id: string;
        name: string;
        value: number;
        color: string;
        time_logged: number;
      }) => {
        obj.push({
          name: element.name,
          value: element.value || 1,
          colorValue: element.color + TEAM_MEMBER_TREE_MAP_COLOR_ALPHA,
          color: element.color + TEAM_MEMBER_TREE_MAP_COLOR_ALPHA,
          label:
            selected === "tasks"
              ? `${element.value} tasks`
              : formatDuration(
                moment.duration(element.value || "0", "seconds"),
              ),
        });
      },
    );

    return res.status(200).send(new ServerResponse(true, obj));
  }

  @HandleExceptions()
  public static async exportAllMembers(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<void> {
    const { searchQuery, sortField, sortOrder, size, offset } =
      this.toPaginationOptions(req.query, [
        "tmiv.name",
        "tmiv.email",
        "u.name",
      ]);
    const { start, end, project, status } = req.query;

    const teamMembers = await this.getTeamMemberInsightData(
      req.user?.team_id,
      start || null,
      end,
      project,
      status,
      searchQuery,
      sortField,
      sortOrder,
      size,
      offset,
      req.query.all,
    );

    const exportDate = moment().format("MMM-DD-YYYY");
    const fileName = `Worklenz - Team Members Export - ${exportDate}`;
    const metadata = {};
    const title = "";

    const workbook = new Excel.Workbook();
    const sheet = workbook.addWorksheet(title);

    sheet.headerFooter = {
      firstHeader: title,
    };

    sheet.columns = [
      { header: "Name", key: "name", width: 50 },
      { header: "Task Count", key: "task_count", width: 25 },
      { header: "Projects Count", key: "projects_count", width: 25 },
      { header: "Email", key: "email", width: 40 },
    ];

    sheet.getCell("A1").value = req.user?.team_name;
    sheet.mergeCells("A1:D1");
    sheet.getCell("A1").alignment = { horizontal: "center" };

    sheet.getCell("A2").value = `Exported on (${exportDate})`;
    sheet.getCell("A2").alignment = { horizontal: "center" };

    sheet.getCell("A3").value = `From ${start || "-"} to ${end || "-"}`;

    sheet.getRow(5).values = ["Name", "Task Count", "Projects Count", "Email"];

    for (const item of teamMembers.data) {
      const data = {
        name: item.name,
        task_count: item.task_count,
        projects_count: item.projects_count,
        email: item.email,
      };
      sheet.addRow(data);
    }

    sheet.getCell("A1").style.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "D9D9D9" },
    };
    sheet.getCell("A1").font = {
      size: 16,
    };

    sheet.getCell("A2").style.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "F2F2F2" },
    };
    sheet.getCell("A2").font = {
      size: 12,
    };

    sheet.getRow(5).font = {
      bold: true,
    };

    res.setHeader("Content-Type", "application/vnd.openxmlformats");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${fileName}.xlsx`,
    );

    await workbook.xlsx.write(res).then(() => {
      res.end();
    });
  }

  @HandleExceptions()
  public static async exportByMember(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<void> {
    const exportDate = moment().format("MMM-DD-YYYY");
    const fileName = `Team Members - ${exportDate}`;
    const title = "";

    const workbook = new Excel.Workbook();

    workbook.addWorksheet(title);

    res.setHeader("Content-Type", "application/vnd.openxmlformats");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename=${fileName}.xlsx`,
    );

    await workbook.xlsx.write(res).then(() => {
      res.end();
    });
  }

  @HandleExceptions()
  public static async toggleMemberActiveStatus(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ) {
    const teamId = req.user?.team_id;
    // Reactivation checks the free seats and then flips the member; hold the owner's lock across
    // both so it cannot race with an invite taking the last seat.
    if (!teamId) return this.toggleMemberActive(req, res);
    return withTeamSeatLock(teamId, () => this.toggleMemberActive(req, res));
  }

  private static async toggleMemberActive(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ) {
    const targetManagementError = await this.ensureManageableTarget(
      req,
      req.params.id,
    );

    if (targetManagementError) {
      return res.status(200).send(targetManagementError);
    }

    // Prevent deactivation of team owners
    const targetRoleName = await getTeamMemberRoleName(req.params.id, req.user?.team_id || '');
    if (targetRoleName === TEAM_ROLE_NAMES.OWNER) {
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "You are not authorized to deactivate the team owner.",
          ),
        );
    }

    if (!req.user?.team_id)
      return res
        .status(200)
        .send(new ServerResponse(false, "Required fields are missing."));

    // check subscription status
    const subscriptionData = await checkTeamSubscriptionStatus(
      req.user?.team_id,
    );
    const isSelfHosted = isSelfHostedLicense(subscriptionData);

    if (!isSelfHosted && statusExclude.includes(subscriptionData.subscription_status)) {
      return res
        .status(200)
        .send(
          new ServerResponse(false, "Please check your subscription status."),
        );
    }

    let data: any;

    if (req.query.active === "true") {
      const q1 = `SELECT active FROM team_members WHERE  id = $1;`;
      const result1 = await db.query(q1, [req.params?.id]);
      const [status] = result1.rows;

      // Check if reactivating an inactive member would exceed limits
      if (!status.active && !isSelfHosted && subscriptionData.team_member_limit_override !== true) {
        const currentCount = parseInt(subscriptionData.current_count) || 0;

        const seatIncrement = await getReactivationSeatIncrement(req.params.id);

        // Check Business plan limits first - Business plans override AppSumo lifetime limits
        if (
          shouldEnforceSeatLimit(subscriptionData)
        ) {
          const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
          if (currentCount + seatIncrement > effectiveUserLimit) {
            const requiredSeats = currentCount + seatIncrement - effectiveUserLimit;
            const obj = {
              seats_enough: false,
              required_count: requiredSeats,
              current_seat_amount: effectiveUserLimit,
            };
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  obj,
                  "Insufficient seats available. Please upgrade your subscription to reactivate this member.",
                ),
              );
          }
        }

        const freePlanError = await this.getFreePlanSeatLimitError(subscriptionData, seatIncrement);
        if (freePlanError) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                freePlanError,
              ),
            );
        }

        // Check AppSumo lifetime deal limit - only applies if not on Business plan
        // Business plans (via ANNUAL_BUSINESS subscription type OR plan_name containing "business") override LTD limits
        const isBusinessPlanAccept = planLiftsLtdMemberLimit(subscriptionData);

        if (
          subscriptionData.is_ltd &&
          subscriptionData.ltd_users &&
          !isBusinessPlanAccept &&
          currentCount + 1 > parseInt(subscriptionData.ltd_users)
        ) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                null,
                "Cannot exceed the maximum number of life time users.",
              ),
            );
        }
      }

      let discardedTimers: IDiscardedTimers = { userId: "", taskIds: [] };
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        // Must run before the toggle: it only matches while the member is still active.
        if (status.active) {
          const updateQ1 = `UPDATE users
                SET active_team = COALESCE(
                  (SELECT id FROM teams WHERE user_id = users.id ORDER BY created_at DESC LIMIT 1),
                  (SELECT tm.team_id FROM team_members tm
                   WHERE tm.user_id = users.id AND tm.active IS TRUE AND tm.id <> $1
                   ORDER BY tm.created_at LIMIT 1))
                WHERE id = (SELECT user_id FROM team_members WHERE id = $1 AND active IS TRUE LIMIT 1);`;
          await client.query(updateQ1, [req.params?.id]);
        }
        const q = `UPDATE team_members SET active = NOT active WHERE id = $1 RETURNING active;`;
        const result = await client.query(q, [req.params?.id]);
        data = result.rows[0];

        // Phase 6: deactivating a member clears their PM elevation (query.active === true branch).
        if (data && data.active === false) {
          await revokeConnectionsForTeamMember(req.params.id, req.user?.id, client);
          discardedTimers = await discardTimersForTeamMember(req.params.id, client);
        }
        await client.query("COMMIT");
        notifyDiscardedTimers(discardedTimers);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      if (data && data.active === false) {
        const cleared = await clearPmAccessForTeamMember(req.params.id);
        if (cleared.length) {
          for (const row of cleared) {
            await ActivityLoggingService.logProjectActivity({
              teamId: row.team_id || req.user?.team_id || "",
              projectId: row.project_id,
              userId: req.user?.id || "",
              i18nKey: LOG_I18N_KEYS.PROJECT_MANAGER_REMOVED,
              projectName: row.project_name || undefined,
            });
          }
          notifyClearedPmRows(cleared, "member_deactivated");
        }
      }

      // const userExists = await this.checkIfUserActiveInOtherTeams(req.user?.owner_id as string, req.query?.email as string);

      // if (subscriptionData.status === "trialing") break;
      // if (!userExists && !subscriptionData.is_credit && !subscriptionData.is_custom) {
      //   if (subscriptionData.subscription_status === "active" && subscriptionData.quantity > 0) {
      //     const operator = req.query.active === "true" ? - 1 : + 1;
      //     const response = await updateUsers(subscriptionData.subscription_id, subscriptionData.quantity + operator);
      //     if (!response.body.subscription_id) return res.status(200).send(new ServerResponse(false, response.message || "Please check your subscription."));
      //   }
      // }
    } else {
      const userExists = await this.checkIfUserActiveInOtherTeams(
        req.user?.owner_id as string,
        req.query?.email as string,
      );

      // if (subscriptionData.status === "trialing") break;
      // if (!userExists && !subscriptionData.is_credit && !subscriptionData.is_custom) {
      //   if (subscriptionData.subscription_status === "active" && subscriptionData.quantity > 0) {
      //     const operator = req.query.active === "true" ? - 1 : + 1;
      //     const response = await updateUsers(subscriptionData.subscription_id, subscriptionData.quantity + operator);
      //     if (!response.body.subscription_id) return res.status(200).send(new ServerResponse(false, response.message || "Please check your subscription."));
      //   }
      // }

      const q1 = `SELECT active FROM team_members WHERE  id = $1;`;
      const result1 = await db.query(q1, [req.params?.id]);
      const [status] = result1.rows;

      // Check if reactivating an inactive member would exceed limits
      if (!status.active && !isSelfHosted && subscriptionData.team_member_limit_override !== true) {
        const currentCount = parseInt(subscriptionData.current_count) || 0;

        const seatIncrement = await getReactivationSeatIncrement(req.params.id);

        // Check Business plan limits first - Business plans override AppSumo lifetime limits
        if (
          shouldEnforceSeatLimit(subscriptionData)
        ) {
          const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
          if (currentCount + seatIncrement > effectiveUserLimit) {
            const requiredSeats = currentCount + seatIncrement - effectiveUserLimit;
            const obj = {
              seats_enough: false,
              required_count: requiredSeats,
              current_seat_amount: effectiveUserLimit,
            };
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  obj,
                  "Insufficient seats available. Please upgrade your subscription to reactivate this member.",
                ),
              );
          }
        }

        const freePlanError = await this.getFreePlanSeatLimitError(subscriptionData, seatIncrement);
        if (freePlanError) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                freePlanError,
              ),
            );
        }

        // Check AppSumo lifetime deal limit - only applies if not on Business plan
        // Business plans (via ANNUAL_BUSINESS subscription type OR plan_name containing "business") override LTD limits
        const isBusinessPlanReactivate = planLiftsLtdMemberLimit(subscriptionData);

        if (
          subscriptionData.is_ltd &&
          subscriptionData.ltd_users &&
          !isBusinessPlanReactivate &&
          currentCount + 1 > parseInt(subscriptionData.ltd_users)
        ) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                null,
                "Cannot exceed the maximum number of life time users.",
              ),
            );
        }

        /**
       * Checks trial user team member limit
       */
        if (subscriptionData.subscription_status === "trialing") {
          const currentTrialMembers = parseInt(subscriptionData.current_count) || 0;

          if (currentTrialMembers + 1 > TRIAL_MEMBER_LIMIT) {
            const obj = {
              error_code: 'SEAT_LIMIT_EXCEEDED',
              seats_enough: false,
              current_members: currentTrialMembers,
              plan_seat_limit: TRIAL_MEMBER_LIMIT,
              business_plan_limit: BUSINESS_PLAN_LIMIT,
              is_appsumo_user: false,
              subscription_type: subscriptionData.subscription_type,
              current_seat_amount: TRIAL_MEMBER_LIMIT,
            };
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  obj,
                  // `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`,
                ),
              );
          }
        }

        /**
         * Checks life_time_deal (AppSumo) user team member limit based on redeemed coupon codes
         */
        if (subscriptionData.subscription_status === "life_time_deal" && subscriptionData.is_ltd) {
          const currentLtdMembers = parseInt(subscriptionData.current_count) || 0;
          const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;

          if (currentLtdMembers + 1 > ltdLimit) {
            const obj = {
              error_code: 'SEAT_LIMIT_EXCEEDED',
              seats_enough: false,
              current_members: currentLtdMembers,
              plan_seat_limit: ltdLimit,
              business_plan_limit: APPSUMO_PLAN_LIMIT,
              is_appsumo_user: true,
              subscription_type: subscriptionData.subscription_type,
              current_seat_amount: ltdLimit,
            };
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  obj,
                  // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`,
                ),
              );
          }
        }
      }

      let discardedTimers: IDiscardedTimers = { userId: "", taskIds: [] };
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        // Must run before the toggle: it only matches while the member is still active.
        if (status.active) {
          const updateQ1 = `UPDATE users
                SET active_team = COALESCE(
                  (SELECT id FROM teams WHERE user_id = users.id ORDER BY created_at DESC LIMIT 1),
                  (SELECT tm.team_id FROM team_members tm
                   WHERE tm.user_id = users.id AND tm.active IS TRUE AND tm.id <> $1
                   ORDER BY tm.created_at LIMIT 1))
                WHERE id = (SELECT user_id FROM team_members WHERE id = $1 AND active IS TRUE LIMIT 1);`;
          await client.query(updateQ1, [req.params?.id]);
        }
        const q = `UPDATE team_members SET active = NOT active WHERE id = $1 RETURNING active;`;
        const result = await client.query(q, [req.params?.id]);
        data = result.rows[0];

        // Phase 6: deactivating a member clears their PM elevation.
        if (data && data.active === false) {
          await revokeConnectionsForTeamMember(req.params.id, req.user?.id, client);
          discardedTimers = await discardTimersForTeamMember(req.params.id, client);
        }
        await client.query("COMMIT");
        notifyDiscardedTimers(discardedTimers);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }

      if (data && data.active === false) {
        const cleared = await clearPmAccessForTeamMember(req.params.id);
        if (cleared.length) {
          for (const row of cleared) {
            await ActivityLoggingService.logProjectActivity({
              teamId: row.team_id || req.user?.team_id || "",
              projectId: row.project_id,
              userId: req.user?.id || "",
              i18nKey: LOG_I18N_KEYS.PROJECT_MANAGER_REMOVED,
              projectName: row.project_name || undefined,
            });
          }
          notifyClearedPmRows(cleared, "member_deactivated");
        }
      }
    }

    if (data) {
      await logTeamMemberEvent(
        req.user,
        data.active ? AUDIT_EVENT_TYPE.MEMBER_ACTIVATED.id : AUDIT_EVENT_TYPE.MEMBER_DEACTIVATED.id,
        req.params.id,
        (memberLabel) =>
          `${data.active ? "Activated" : "Deactivated"} ${memberLabel} in ${req.user?.team_name || "the team"}`
      );
    }

    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          [],
          `Team member ${data.active ? " activated" : " deactivated"} successfully.`,
        ),
      );
  }

  @HandleExceptions({
    raisedExceptions: {
      ERROR_EMAIL_INVITATION_EXISTS: `Team member with email "{0}" already exists.`,
      ERROR_TRIAL_MEMBER_LIMIT_EXCEEDED:
        "Trial users cannot exceed {0} team members. Please upgrade to add more members.",
    },
  })
  public static async addTeamMember(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    req.body.team_id = req.params?.id || null;

    // The role validator applies to the active team, so it cannot authorize a
    // different team supplied in the route.
    if (!req.user?.team_id || req.body.team_id !== req.user.team_id) {
      return res.status(403).send(new ServerResponse(false, null, "You are not authorized to perform this action"));
    }

    if (!req.body.team_id || !req.user?.id)
      return res
        .status(200)
        .send(new ServerResponse(false, "Required fields are missing."));

    // Keep the addresses used for seat checks and insertion identical; create_team_member
    // does not trim whitespace inside JSON array values.
    if (Array.isArray(req.body.emails)) {
      req.body.emails = req.body.emails.map((email: unknown) =>
        String(email ?? "").trim().toLowerCase(),
      );
    }

    // The plan is read, the seats checked and the members inserted under the owner's seat lock, so
    // neither a concurrent invite nor a DirectPay checkout hold can change the count in between.
    return withTeamSeatLock(req.body.team_id, () => this.addTeamMemberUnderSeatLock(req, res));
  }

  private static async addTeamMemberUnderSeatLock(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    if (!req.user)
      return res
        .status(200)
        .send(new ServerResponse(false, "Required fields are missing."));

    // check the subscription status
    const subscriptionData = await checkTeamSubscriptionStatus(
      req.body.team_id,
    );

    if (isSelfHostedLicense(subscriptionData)) {
      const invited = await this.createOrInviteMembers(req.body, req.user as IPassportSession);
      return res
        .status(200)
        .send(
          new ServerResponse(
            true,
            invited,
            `Your teammates will get an email that gives them access to your team.`,
          ).withTitle("Invitations sent"),
        );
    }

    if (statusExclude.includes(subscriptionData.subscription_status)) {
      return res
        .status(200)
        .send(
          new ServerResponse(false, "Please check your subscription status."),
        );
    }

    /**
     * Checks trial user team member limit
     */
    if (subscriptionData.subscription_status === "trialing" && subscriptionData.team_member_limit_override !== true) {
      const currentTrialMembers = parseInt(subscriptionData.current_count) || 0;
      const emailsToAdd = req.body.emails?.length || 1;

      if (currentTrialMembers + emailsToAdd > TRIAL_MEMBER_LIMIT) {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              null,
              `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`,
            ),
          );
      }
    }

    if (subscriptionData.subscription_type === "FREE" && subscriptionData.team_member_limit_override !== true) {
      const emailsToAdd = await this.countNewSeatIdentities(req.user?.owner_id, req.body.team_id, req.body.emails);
      const freePlanError = await this.getFreePlanSeatLimitError(subscriptionData, emailsToAdd);
      if (freePlanError) {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              freePlanError,
            ),
          );
      }
    }

    // Per-user Paddle Billing plans sell a fixed number of seats that members fill later, so adding
    // a member never changes the quantity here: it only has to fit the purchased seats.
    // Paddle Classic subscriptions keep the original behavior below.
    // Per-user DirectPay (LKR) plans are sold by seat the same way and take the same path, as does
    // any plan while a per-user DirectPay checkout holds seats (e.g. a flat custom plan switching).
    if (
      ((subscriptionData.billing_provider === "paddle_billing" &&
        subscriptionData.subscription_status === "active") ||
        getPerUserCustomSeats(subscriptionData) > 0 ||
        hasPendingCheckoutSeats(subscriptionData)) &&
      subscriptionData.team_member_limit_override !== true
    ) {
      const teamId: string = req.body.team_id;
      const user = req.user;

      // Already under the owner's seat lock (see addTeamMember), on a fresh member count.
      {
        const current = subscriptionData;
        const seatLimit = getTeamMemberSeatLimit(current);
        const currentMembers = parseInt(current.current_count) || 0;
        // Only distinct addresses that are not already an active seat under this owner take a seat.
        const emailsToAdd = await this.countNewSeatIdentities(user?.owner_id, teamId, req.body.emails);
        if (currentMembers + emailsToAdd > seatLimit) {
          return res.status(200).send(
            new ServerResponse(
              false,
              {
                error_code: "SEAT_LIMIT_EXCEEDED",
                seats_enough: false,
                required_count: currentMembers + emailsToAdd - seatLimit,
                current_members: currentMembers,
                plan_seat_limit: seatLimit,
                current_seat_amount: seatLimit,
                subscription_type: current.subscription_type,
              },
              "Not enough seats. Add more seats to invite this member.",
            ),
          );
        }

        const invited = await this.createOrInviteMembers(req.body, user);
        return res
          .status(200)
          .send(
            new ServerResponse(
              true,
              invited,
              `Your teammates will get an email that gives them access to your team.`,
            ).withTitle("Invitations sent"),
          );
      }
    } else if (!subscriptionData.is_credit && !subscriptionData.is_custom) {
      if (subscriptionData.subscription_status === "active") {
        const response = await updateUsers(
          subscriptionData.subscription_ref ?? subscriptionData.subscription_id,
          subscriptionData.quantity + (req.body.emails.length || 1),
        );
        if (!response.body.subscription_id)
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                response.message || "Please check your subscription.",
              ),
            );
      }
    }

    const newMembers = await this.createOrInviteMembers(req.body, req.user);
    return res
      .status(200)
      .send(
        new ServerResponse(
          true,
          newMembers,
          `Your teammates will get an email that gives them access to your team.`,
        ).withTitle("Invitations sent"),
      );
  }

  // Team Invitation Links Methods

  @HandleExceptions()
  public static async generateTeamInvitationLink(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const {
      job_title_id,
      role_name = "MEMBER",
      is_admin = false,
      max_usage = null,
    } = req.body;
    const teamId = req.user?.team_id;
    const userId = req.user?.id;

    if (!teamId || !userId) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Required fields are missing."));
    }

    // Check subscription status
    const subscriptionData = await checkTeamSubscriptionStatus(teamId);

    // Handle self-hosted subscriptions - allow link generation
    if (isSelfHostedLicense(subscriptionData)) {
      // Self-hosted can generate links without restrictions
    } else {
      // Check if subscription status is valid
      if (statusExclude.includes(subscriptionData.subscription_status)) {
        return res
          .status(200)
          .send(
            new ServerResponse(
              false,
              null,
              "Unable to generate invitation link! Please check your subscription status.",
            ),
          );
      }

      // Check trial user limit - warn if close to limit (skip for Business plan trials)
      if (subscriptionData.subscription_status === "trialing") {
        const currentTrialMembers =
          parseInt(subscriptionData.current_count) || 0;
        if (currentTrialMembers >= TRIAL_MEMBER_LIMIT) {
          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            current_members: currentTrialMembers,
            plan_seat_limit: TRIAL_MEMBER_LIMIT,
            business_plan_limit: BUSINESS_PLAN_LIMIT,
            is_appsumo_user: false,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: TRIAL_MEMBER_LIMIT,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`,
              ),
            );
        }

      }

      // Check life_time_deal (AppSumo) user limit for link generation
      if (subscriptionData.subscription_status === "life_time_deal" && subscriptionData.is_ltd) {
        const currentLtdMembers = parseInt(subscriptionData.current_count) || 0;
        const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;

        if (currentLtdMembers >= ltdLimit) {
          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            current_members: currentLtdMembers,
            plan_seat_limit: ltdLimit,
            business_plan_limit: APPSUMO_PLAN_LIMIT,
            is_appsumo_user: true,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: ltdLimit,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`,
              ),
            );
        }
      }

      // Check seat availability for active subscriptions (Business plans override LTD limits)
      if (
        subscriptionData.team_member_limit_override !== true &&
        shouldEnforceSeatLimit(subscriptionData)
      ) {
        const currentCount = parseInt(subscriptionData.current_count) || 0;
        const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
        if (currentCount >= effectiveUserLimit) {
          const requiredSeats = 1; // At least 1 more seat needed
          const isAppSumoUser = subscriptionData.is_ltd === true;

          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            required_count: requiredSeats,
            current_members: currentCount,
            plan_seat_limit: effectiveUserLimit,
            business_plan_limit: APPSUMO_PLAN_LIMIT,
            is_appsumo_user: isAppSumoUser,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: effectiveUserLimit,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // isAppSumoUser
                //   ? `Your AppSumo plan includes ${effectiveUserLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`
                //   : "Insufficient seats available. Please upgrade your subscription before generating invitation links.",
              ),
            );
        }
      }

      // Check LTD user limits - only applies if not on Business plan (check both subscription_type and plan_name)
      const isBusinessPlan = planLiftsLtdMemberLimit(subscriptionData);
      if (
        subscriptionData.is_ltd &&
        subscriptionData.current_count &&
        !isBusinessPlan &&
        subscriptionData.team_member_limit_override !== true
      ) {
        const currentCount = parseInt(subscriptionData.current_count) || 0;
        const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;
        if (currentCount >= ltdLimit) {
          const obj = {
            error_code: 'SEAT_LIMIT_EXCEEDED',
            seats_enough: false,
            current_members: currentCount,
            plan_seat_limit: ltdLimit,
            business_plan_limit: APPSUMO_PLAN_LIMIT,
            is_appsumo_user: true,
            subscription_type: subscriptionData.subscription_type,
            current_seat_amount: ltdLimit,
          };
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                obj,
                // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`,
              ),
            );
        }
      }
    }

    try {
      // Check if an active and non-expired link already exists for this team
      const checkQuery = `
        SELECT id, token, expires_at, created_at, status
        FROM team_invitation_links
        WHERE team_id = $1 AND status = 'active' AND expires_at > NOW()
        ORDER BY created_at DESC
        LIMIT 1
      `;
      const checkResult = await db.query(checkQuery, [teamId]);

      let invitationLink;
      let message = "Team invitation link generated successfully";

      if (checkResult.rows.length > 0) {
        // Active and non-expired link exists, return it
        invitationLink = checkResult.rows[0];
        message = "Active invitation link already exists";
      } else {
        // Check if there's an inactive or expired link we can reactivate
        const inactiveQuery = `
          SELECT id, token, expires_at, created_at, status
          FROM team_invitation_links
          WHERE team_id = $1 AND (status != 'active' OR expires_at <= NOW())
          ORDER BY created_at DESC
          LIMIT 1
        `;
        const inactiveResult = await db.query(inactiveQuery, [teamId]);

        // Generate a secure token
        const token = crypto.randomBytes(32).toString("hex");

        // Set expiration to 7 days from now
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);

        if (inactiveResult.rows.length > 0) {
          // Update existing inactive link
          const updateQuery = `
            UPDATE team_invitation_links
            SET token = $2, created_by = $3, expires_at = $4, job_title_id = $5,
                role_name = $6, is_admin = $7, max_usage = $8, status = 'active',
                usage_count = 0, updated_at = NOW()
            WHERE id = $1
            RETURNING id, token, expires_at, created_at
          `;

          const result = await db.query(updateQuery, [
            inactiveResult.rows[0].id,
            token,
            userId,
            expiresAt,
            job_title_id,
            role_name,
            is_admin,
            max_usage,
          ]);

          invitationLink = result.rows[0];
          message = "Team invitation link generated successfully";
        } else {
          // Create new invitation link
          const insertQuery = `
            INSERT INTO team_invitation_links (
              team_id, token, created_by, expires_at, job_title_id,
              role_name, is_admin, max_usage
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING id, token, expires_at, created_at
          `;

          const result = await db.query(insertQuery, [
            teamId,
            token,
            userId,
            expiresAt,
            job_title_id,
            role_name,
            is_admin,
            max_usage,
          ]);

          invitationLink = result.rows[0];
        }
      }

      if (checkResult.rows.length === 0) {
        logTeamEvent(
          req.user,
          AUDIT_EVENT_TYPE.INVITATION_LINK_CREATED.id,
          `Created an invitation link for ${req.user?.team_name || "the team"} (role: ${role_name}, expires in 7 days)`
        );
      }

      // Generate the full invitation URL
      const baseUrl = process.env.FRONTEND_URL || "http://localhost:4200";
      const invitationUrl = `${baseUrl}/invite/team/${invitationLink.token}`;

      return res.status(200).send(
        new ServerResponse(
          true,
          {
            ...invitationLink,
            invitation_url: invitationUrl,
            expires_in_days: 7,
          },
          message,
        ),
      );
    } catch (error) {
      console.error("Error generating team invitation link:", error);
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "Failed to generate invitation link. Please try again.",
          ),
        );
    }
  }

  @HandleExceptions()
  public static async validateTeamInvitationLink(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { token } = req.params;

    if (!token) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Invalid invitation link."));
    }

    try {
      const q = `SELECT * FROM validate_invitation_link($1, 'team')`;
      const result = await db.query(q, [token]);
      const [validation] = result.rows;

      if (!validation.is_valid) {
        return res
          .status(200)
          .send(new ServerResponse(false, null, validation.error_message));
      }

      // Get team information
      const teamQuery = `
        SELECT t.id, t.name, u.name as owner_name
        FROM teams t
        JOIN users u ON t.user_id = u.id
        WHERE t.id = $1
      `;
      const teamResult = await db.query(teamQuery, [validation.team_id]);
      const [team] = teamResult.rows;

      return res.status(200).send(
        new ServerResponse(true, {
          team,
          invitation: {
            expires_at: validation.expires_at,
            job_title_id: validation.job_title_id,
            role_name: validation.role_name,
            is_admin: validation.is_admin,
          },
        }),
      );
    } catch (error) {
      console.error("Error validating team invitation link:", error);
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "Failed to validate invitation link.",
          ),
        );
    }
  }

  @HandleExceptions()
  public static async acceptTeamInvitationByLink(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { token } = req.params;
    const { name, email: rawEmail } = req.body;
    const userId = req.user?.id;
    const email = String(rawEmail ?? "").trim().toLowerCase();

    if (!token || !name || !email) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Required fields are missing."));
    }

    try {
      // Validate the invitation link
      const validationQuery = `SELECT * FROM validate_invitation_link($1, 'team')`;
      const validationResult = await db.query(validationQuery, [token]);
      const [validation] = validationResult.rows;

      if (!validation.is_valid) {
        return res
          .status(200)
          .send(new ServerResponse(false, null, validation.error_message));
      }

      const teamId = validation.team_id;

      // Seat check and insert run under the owner's lock so concurrent joins cannot both take the last seat.
      return await withTeamSeatLock(teamId, async () => {

      // Get team owner ID for checking user existence
      const ownerQuery = `
        SELECT u.id, u.name, t.name as team_name, t.user_id as owner_id
        FROM teams t
        JOIN users u ON t.user_id = u.id
        WHERE t.id = $1
      `;
      const ownerResult = await db.query(ownerQuery, [teamId]);
      const [owner] = ownerResult.rows;

      // An active target-team membership (including a guest-only project member) is
      // not a new seat, so return before applying any new-member limit. Inactive
      // memberships must not switch the user's active team without being reactivated.
      let targetMembership: { active?: boolean } | undefined;
      if (userId) {
        const existingMemberQuery = `
          SELECT active FROM team_members
          WHERE user_id = $1 AND team_id = $2
          ORDER BY active DESC
          LIMIT 1
        `;
        const existingResult = await db.query(existingMemberQuery, [
          userId,
          teamId,
        ]);
        const [existingMember] = existingResult.rows;
        targetMembership = existingMember;
      }

      if (!targetMembership) {
        const emailMembershipQuery = `
          SELECT active FROM team_member_info_view
          WHERE LOWER(email) = LOWER($1::TEXT) AND team_id = $2
          ORDER BY active DESC
          LIMIT 1
        `;
        const emailResult = await db.query(emailMembershipQuery, [email, teamId]);
        const [emailMembership] = emailResult.rows;
        targetMembership = emailMembership;
      }

      if (targetMembership) {
        if (targetMembership.active !== true) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                null,
                "Your membership in this team is inactive. Please ask the team owner to reactivate it.",
              ),
            );
        }

        if (userId) {
          const setActiveTeamQuery = `SELECT set_active_team($1, $2)`;
          await db.query(setActiveTeamQuery, [userId, teamId]);
        }
        return res
          .status(200)
          .send(
            new ServerResponse(
              true,
              { team_id: teamId },
              "You are already a member of this team.",
            ),
          );
      }

      // Determine whether this join adds a counted seat: active non-guest memberships are
      // already counted, while guest-only memberships take a seat when given regular access.
      const alreadyCounted = await hasCountedSeat(owner.owner_id, email);
      const incrementBy = alreadyCounted ? 0 : 1;

      // Check subscription status for the target team
      const subscriptionData = await checkTeamSubscriptionStatus(teamId);

      // Handle self-hosted subscriptions
      if (isSelfHostedLicense(subscriptionData)) {
        // Self-hosted can accept invitations without restrictions
      } else {
        // Check if subscription status is valid
        if (statusExclude.includes(subscriptionData.subscription_status)) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                null,
                "Unable to join team! Please check team subscription status.",
              ),
            );
        }

        // Check seat availability for active subscriptions (Business plans override LTD limits)
        if (
          subscriptionData.team_member_limit_override !== true &&
          shouldEnforceSeatLimit(subscriptionData)
        ) {
          const updatedCount =
            parseInt(subscriptionData.current_count) + incrementBy;
          const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
          const requiredSeats = updatedCount - effectiveUserLimit;
          if (updatedCount > effectiveUserLimit) {
            const obj = {
              seats_enough: false,
              required_count: requiredSeats,
              current_seat_amount: effectiveUserLimit,
            };
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  obj,
                  `Insufficient seats available. The team needs ${requiredSeats} more seat${requiredSeats > 1 ? "s" : ""} to add you. Please ask the team owner to upgrade.`,
                ),
              );
          }
        }

        const freePlanError = await this.getFreePlanSeatLimitError(subscriptionData, incrementBy);
        if (freePlanError) {
          return res
            .status(200)
            .send(
              new ServerResponse(
                false,
                freePlanError,
              ),
            );
        }

        // Check LTD user limits - only applies if not on Business plan
        // Business plans (via ANNUAL_BUSINESS subscription type OR plan_name containing "business") override LTD limits
        const isBusinessPlanLink = planLiftsLtdMemberLimit(subscriptionData);

        if (
          incrementBy > 0 &&
          subscriptionData.is_ltd &&
          subscriptionData.current_count &&
          !isBusinessPlanLink &&
          subscriptionData.team_member_limit_override !== true
        ) {
          const currentCount = parseInt(subscriptionData.current_count) || 0;
          const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;
          if (currentCount + incrementBy > ltdLimit) {
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  null,
                  "Cannot exceed the maximum number of lifetime users. Please ask the team owner to upgrade.",
                ),
              );
          }
        }

        // Check trial member limit
        if (subscriptionData.subscription_status === "trialing" && subscriptionData.team_member_limit_override !== true) {
          const currentTrialMembers =
            parseInt(subscriptionData.current_count) || 0;
          if (currentTrialMembers + incrementBy > TRIAL_MEMBER_LIMIT) {
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  null,
                  `Trial teams cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please ask the team owner to upgrade.`,
                ),
              );
          }
        }

        if (subscriptionData.subscription_status === "life_time_deal" && subscriptionData.is_ltd) {
          const currentLtdMembers = parseInt(subscriptionData.current_count) || 0;
          const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;

          if (currentLtdMembers >= ltdLimit) {
            return res
              .status(200)
              .send(
                new ServerResponse(
                  false,
                  null,
                  `The team cannot exceed ${ltdLimit} team members.Please ask the team owner to upgrade.`,
                ),
              );
          }
        }
      }

      // Create team member using the existing function
      const memberData = {
        team_id: teamId,
        emails: [email],
        names: [name],
        job_title_id: validation.job_title_id,
        role_name: validation.role_name,
        is_admin: validation.is_admin,
        user_id: userId, // If user is logged in
      };

      const mockUser: IPassportSession = {
        id: owner.id,
        name: owner.name,
        team_id: teamId,
        team_name: owner.team_name,
        owner_id: owner.owner_id,
      } as IPassportSession;

      const newMembers = await this.createOrInviteMembers(memberData, mockUser);

      // Record the invitation link usage
      if (newMembers && newMembers.length > 0) {
        const member = newMembers[0];
        const usageQuery = `
          INSERT INTO invitation_link_usage (
            team_invitation_link_id, user_id, team_member_id,
            email, name, ip_address, user_agent
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
        `;

        const ipAddress = req.ip || req.connection?.remoteAddress;
        const userAgent = req.get("User-Agent");

        await db.query(usageQuery, [
          validation.link_id,
          userId,
          member.team_member_id,
          email,
          name,
          ipAddress,
          userAgent,
        ]);

        // Set the joined team as active for the user
        if (userId) {
          const setActiveTeamQuery = `SELECT set_active_team($1, $2)`;
          await db.query(setActiveTeamQuery, [userId, teamId]);
        }

        // The member is created under a stand-in owner session with no workspace, so the
        // workspace is resolved from the team itself.
        const workspace = await resolveOrganizationIdForUserId(owner.id, teamId);
        if (workspace) {
          logAuditEvent({
            organizationId: workspace.organizationId,
            teamId,
            actor: { userId: userId || null, name: name || email },
            eventType: AUDIT_EVENT_TYPE.MEMBER_JOINED.id,
            description: `${name || email} joined ${owner.team_name || "the team"} using an invitation link`,
          });
        }
      }

      return res
        .status(200)
        .send(
          new ServerResponse(
            true,
            { team_id: teamId, members: newMembers },
            "Successfully joined the team!",
          ),
        );
      });
    } catch (error) {
      console.error("Error accepting team invitation:", error);
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "Failed to join team. Please try again.",
          ),
        );
    }
  }

  @HandleExceptions()
  public static async revokeTeamInvitationLink(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const teamId = req.user?.team_id;
    const userId = req.user?.id;

    if (!teamId || !userId) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Required fields are missing."));
    }

    try {
      const q = `
        UPDATE team_invitation_links
        SET status = 'revoked', updated_at = NOW()
        WHERE team_id = $1 AND status = 'active'
        RETURNING id
      `;

      const result = await db.query(q, [teamId]);

      if (result.rows.length === 0) {
        return res
          .status(200)
          .send(
            new ServerResponse(false, null, "No active invitation link found."),
          );
      }

      logTeamEvent(
        req.user,
        AUDIT_EVENT_TYPE.INVITATION_LINK_REVOKED.id,
        `Revoked the invitation link for ${req.user?.team_name || "the team"}`
      );

      return res
        .status(200)
        .send(
          new ServerResponse(
            true,
            null,
            "Invitation link has been deactivated.",
          ),
        );
    } catch (error) {
      console.error("Error revoking team invitation link:", error);
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "Failed to deactivate invitation link.",
          ),
        );
    }
  }

  @HandleExceptions()
  public static async getTeamInvitationLinkStatus(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const teamId = req.user?.team_id;

    if (!teamId) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Required fields are missing."));
    }

    try {
      const q = `
        SELECT id, token, expires_at, status, usage_count, max_usage, created_at
        FROM team_invitation_links
        WHERE team_id = $1 AND status = 'active'
        ORDER BY created_at DESC
        LIMIT 1
      `;

      const result = await db.query(q, [teamId]);

      if (result.rows.length === 0) {
        return res
          .status(200)
          .send(new ServerResponse(true, { has_active_link: false }));
      }

      const [link] = result.rows;
      const baseUrl = process.env.FRONTEND_URL || "http://localhost:4200";
      const invitationUrl = `${baseUrl}/invite/team/${link.token}`;

      return res.status(200).send(
        new ServerResponse(true, {
          has_active_link: true,
          invitation_url: invitationUrl,
          expires_at: link.expires_at,
          usage_count: link.usage_count,
          max_usage: link.max_usage,
          created_at: link.created_at,
        }),
      );
    } catch (error) {
      console.error("Error getting team invitation link status:", error);
      return res
        .status(200)
        .send(
          new ServerResponse(
            false,
            null,
            "Failed to get invitation link status.",
          ),
        );
    }
  }
}
