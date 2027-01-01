import { planLiftsLtdMemberLimit } from "../shared/entitlements/gates";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { IPassportSession } from "../interfaces/passport-session";
import crypto from "crypto";

import db from "../config/db";
import { ServerResponse } from "../models/server-response";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";
import { withTeamSeatLock } from "../shared/team-seat-lock";
import { hasCountedSeat } from "../shared/seat-identity";
import { getColor, log_error } from "../shared/utils";
import TeamMembersController from "./team-members-controller";
import { isSelfHostedLicense } from "../shared/deployment-mode";
import { checkTeamSubscriptionStatus } from "../shared/paddle-utils";
import { updateUsers } from "../shared/paddle-requests";
import { statusExclude, TRIAL_MEMBER_LIMIT, APPSUMO_PLAN_LIMIT, BUSINESS_PLAN_LIMIT } from "../shared/constants";
import { getPerUserCustomSeats, getTeamMemberSeatLimit, hasPendingCheckoutSeats, shouldEnforceSeatLimit } from "../shared/subscription-limits";
import { getGuestSeatLimit } from "../shared/guest-seat-limits";
import { NotificationsService } from "../services/notifications/notifications.service";
import { sendInvitationEmail } from "../shared/email-templates";
import { hasTeamAdminPrivileges, normalizeTeamRoleName, TEAM_ROLE_NAMES } from "../shared/team-permissions";
import { getProjectAccessForRequest } from "../shared/project-access";
import { IO } from "../shared/io";
import { SocketEvents } from "../socket.io/events";
import { emitProjectPermissionChanged } from "../shared/pm-lifecycle";
import { AUDIT_EVENT_TYPE } from "../shared/audit-log-constants";
import { logAuditEvent, resolveOrganizationIdForUserId } from "../services/audit-log.service";
import {
  captureTeamMember,
  getProjectMemberLabelsById,
  logProjectMemberAdded,
  logProjectMemberRemoved,
  logTeamEvent,
  logTeamMemberEvent,
} from "../services/team-member-audit.service";

const normalizeProjectAccessLevel = (value: unknown): string => {
  const accessLevel = String(value ?? '').trim().toUpperCase();
  return accessLevel || 'MEMBER';
};

const PM_ELEVATED_ACCESS_LEVELS = new Set([
  "PROJECT_MANAGER",
  "ADMIN",
  "TEAM_LEAD",
  "TEAM-LEAD",
]);

const isMemberOrGuestAccess = (accessLevel: string): boolean =>
  accessLevel === "MEMBER" || accessLevel === "GUEST";

/**
 * Without assignPm (PMs / Team Leads), only Member or Guest may be assigned.
 * Returns an error ServerResponse payload shape for the caller, or null if OK.
 */
const enforceNonElevatedAccessLevel = (
  accessLevel: string
): { status: number; body: ServerResponse<null> } | null => {
  if (PM_ELEVATED_ACCESS_LEVELS.has(accessLevel)) {
    return {
      status: 403,
      body: new ServerResponse(
        false,
        null,
        "You are not authorized to assign project managers or admins."
      ),
    };
  }
  return null;
};

export default class ProjectMembersController extends WorklenzControllerBase {

  private static async getInheritedAccessLevel(teamMemberId: string | undefined, teamId: string): Promise<string | undefined> {
    if (!teamMemberId) return undefined;

    const result = await db.query(
      `SELECT CASE WHEN is_guest THEN 'GUEST' ELSE NULL END AS access_level
       FROM team_members
       WHERE id = $1 AND team_id = $2
       LIMIT 1`,
      [teamMemberId, teamId],
    );

    return result.rows[0]?.access_level;
  }

  public static async checkIfUserAlreadyExists(owner_id: string, email: string) {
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

  /** Project membership checks must stay inside the target team. */
  public static async checkIfUserAlreadyExistsInTeam(teamId: string, email: string): Promise<boolean> {
    const result = await db.query(
      `SELECT EXISTS(SELECT 1 FROM team_member_info_view
        WHERE LOWER(email) = LOWER($1::TEXT) AND team_id = $2::UUID) AS exists;`,
      [email.trim(), teamId],
    );
    return result.rows[0]?.exists === true;
  }

  /**
   * @param auditUser Session of the person adding the member; when given, the addition is
   * written to the workspace Audit Log. Omitted for self-service joins, which log their own entry.
   */
  public static async createOrInviteMembers(body: any, auditUser?: IPassportSession) {
    if (!body) return;

    const q = `SELECT create_project_member($1) AS res;`;

    const result = await db.query(q, [JSON.stringify(body)]);
    const [data] = result.rows;

    const response = data.res;

    if (auditUser && body.project_id && body.team_member_id) {
      await logProjectMemberAdded(auditUser, body.project_id, body.team_member_id);
    }

    if (response?.notification && response?.member_user_id) {
      NotificationsService.sendNotification({
        receiver_socket_id: response.socket_id,
        project: response.project,
        message: response.notification,
        project_color: response.project_color,
        project_id: response.project_id,
        team: response.team,
        team_id: body.team_id
      });
    }
    return data;
  }

  private static async getGuestLimitError(teamId: string | undefined, accessLevel: string | undefined, subscriptionData?: any) {
    const normalizedAccessLevel = String(accessLevel ?? '').toUpperCase();
    if (!teamId || normalizedAccessLevel !== "GUEST") return null;

    const guestLimitInfo = await getGuestSeatLimit(teamId);

    if (!guestLimitInfo.can_add_guest) {
      return new ServerResponse(false, {
        error_code: 'GUEST_LIMIT_EXCEEDED',
        guests_enough: false,
        current_guests: guestLimitInfo.current_guest_count,
        plan_guest_limit: guestLimitInfo.guest_limit,
        plan_tier: guestLimitInfo.plan_tier,
        subscription_type: subscriptionData?.subscription_type,
        upgrade_required: true,
        message: guestLimitInfo.error_message
      }, guestLimitInfo.error_message);
    }

    return null;
  }

  @HandleExceptions({
    raisedExceptions: {
      "MEMBER_DIFFERENT_ACCESS_LEVEL": "Guest users cannot also be regular team members, and vice versa. This user already has a conflicting access level in another project. To change their role, first remove them from all projects within this team."
    }
  })
  public static async create(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const sessionUser = req.user;
    const teamId = sessionUser?.team_id;
    if (!sessionUser || !teamId) {
      return res.status(200).send(new ServerResponse(false, null, "Required fields are missing."));
    }

    const projectId = (req.body.project_id || req.query.current_project_id) as string | undefined;
    if (!projectId) {
      return res.status(200).send(new ServerResponse(false, null, "Project id is required."));
    }

    req.body.user_id = sessionUser.id;
    req.body.team_id = teamId;
    req.body.project_id = projectId;

    // Default to MEMBER access level - can be changed later if needed
    const inheritedAccessLevel = !req.body.access_level
      ? await ProjectMembersController.getInheritedAccessLevel(req.body.team_member_id, teamId)
      : undefined;
    req.body.access_level = normalizeProjectAccessLevel(inheritedAccessLevel || req.body.access_level);

    // Phase 2: PMs may only add Member/Guest — never promote to PM/Admin.
    const access = await getProjectAccessForRequest(req, projectId);
    if (!access.permissions.assignPm) {
      const elevatedError = enforceNonElevatedAccessLevel(req.body.access_level);
      if (elevatedError) {
        return res.status(elevatedError.status).send(elevatedError.body);
      }
      if (!isMemberOrGuestAccess(req.body.access_level)) {
        req.body.access_level = "MEMBER";
      }
    }

    // Regular access can turn a guest-only member into a counted seat, so the check and the insert
    // run under the owner's seat lock, like every other seat-taking add.
    return withTeamSeatLock(teamId, async () => {
      const subscriptionData = await checkTeamSubscriptionStatus(teamId);
      const guestLimitError = await ProjectMembersController.getGuestLimitError(teamId, req.body.access_level, subscriptionData);

      if (guestLimitError) {
        return res.status(200).send(guestLimitError);
      }

      const seatLimitError = await ProjectMembersController.getExistingMemberSeatError(
        req.body.team_member_id,
        req.body.access_level,
        subscriptionData,
      );
      if (seatLimitError) return res.status(200).send(seatLimitError);

      const data = await ProjectMembersController.createOrInviteMembers(req.body, sessionUser);
      return res.status(200).send(new ServerResponse(true, data));
    });
  }

  /**
   * Seat check for giving an existing team member regular project access. It adds a seat only when
   * the member is active and their email holds no counted seat yet (e.g. they are guest-only).
   */
  private static async getExistingMemberSeatError(
    teamMemberId: unknown,
    accessLevel: string | undefined,
    subscriptionData: any,
  ): Promise<ServerResponse<unknown> | null> {
    if (accessLevel === "GUEST" || typeof teamMemberId !== "string" || !teamMemberId) return null;
    if (subscriptionData?.team_member_limit_override === true) return null;
    if (subscriptionData?.subscription_type === "SELF_HOSTED") return null;
    if (!shouldEnforceSeatLimit(subscriptionData)) return null;

    const memberResult = await db.query(
      `SELECT tm.active, tmiv.email, t.user_id AS owner_id
         FROM team_members tm
         JOIN teams t ON t.id = tm.team_id
         JOIN team_member_info_view tmiv ON tmiv.team_member_id = tm.id
        WHERE tm.id = $1::UUID
        LIMIT 1;`,
      [teamMemberId],
    );
    const member = memberResult.rows[0];
    if (!member || member.active !== true || !member.email) return null;
    if (await hasCountedSeat(member.owner_id, member.email)) return null;

    const currentCount = parseInt(subscriptionData.current_count) || 0;
    const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
    if (currentCount + 1 <= effectiveUserLimit) return null;

    return new ServerResponse(false, {
      error_code: "SEAT_LIMIT_EXCEEDED",
      seats_enough: false,
      required_count: currentCount + 1 - effectiveUserLimit,
      current_members: currentCount,
      plan_seat_limit: effectiveUserLimit,
      business_plan_limit: APPSUMO_PLAN_LIMIT,
      is_appsumo_user: subscriptionData.is_ltd === true,
      subscription_type: subscriptionData.subscription_type,
      current_seat_amount: effectiveUserLimit,
    });
  }

  @HandleExceptions({
    raisedExceptions: {
      "ERROR_EMAIL_INVITATION_EXISTS": "Member already have a pending invitation that has not been accepted.",
      "MEMBER_DIFFERENT_ACCESS_LEVEL": "Guest users cannot also be regular team members, and vice versa. This user already has a conflicting access level in another project. To change their role, first remove them from all projects within this team.",
      "ERROR_TRIAL_MEMBER_LIMIT_EXCEEDED": "Trial users cannot exceed {0} team members. Please upgrade to add more members."
    }
  })
  public static async createByEmail(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const sessionUser = req.user;
    const teamId = sessionUser?.team_id;
    if (!sessionUser || !teamId) return res.status(200).send(new ServerResponse(false, "Required fields are missing."));

    // Seat check and insert under the owner's seat lock so concurrent invites cannot both take the last seat.
    return withTeamSeatLock(teamId, async () => {

    const projectId = (req.body.project_id || req.query.current_project_id) as string | undefined;
    if (!projectId) {
      return res.status(200).send(new ServerResponse(false, null, "Project id is required."));
    }

    req.body.user_id = sessionUser.id;
    req.body.team_id = teamId;
    req.body.project_id = projectId;
    req.body.access_level = normalizeProjectAccessLevel(req.body.access_level);

    // PMs (no assignPm) may only invite Member/Guest; cannot set Admin / Team Lead team roles.
    const access = await getProjectAccessForRequest(req, projectId);
    if (!access.permissions.assignPm) {
      const elevatedError = enforceNonElevatedAccessLevel(req.body.access_level);
      if (elevatedError) {
        return res.status(elevatedError.status).send(elevatedError.body);
      }
      if (!isMemberOrGuestAccess(req.body.access_level)) {
        req.body.access_level = "MEMBER";
      }
      req.body.role_name = TEAM_ROLE_NAMES.MEMBER;
      req.body.is_admin = false;
    }

    // check the subscription status
    const subscriptionData = await checkTeamSubscriptionStatus(teamId);

    const isSelfHosted = isSelfHostedLicense(subscriptionData);

    if (!isSelfHosted && statusExclude.includes(subscriptionData.subscription_status)) {
      return res.status(200).send(new ServerResponse(false, null, "Unable to add user! Please check your subscription status."));
    }

    if (
      !isSelfHosted &&
      subscriptionData.subscription_status === "trialing" &&
      subscriptionData.team_member_limit_override !== true
    ) {
      const currentTrialMembers = parseInt(subscriptionData.current_count) || 0;

      if (currentTrialMembers + 1 > TRIAL_MEMBER_LIMIT) {
        return res.status(200).send(
          new ServerResponse(
            false,
            {
              error_code: "SEAT_LIMIT_EXCEEDED",
              current_members: currentTrialMembers,
              plan_seat_limit: TRIAL_MEMBER_LIMIT,
              business_plan_limit: BUSINESS_PLAN_LIMIT,
            },
            `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`,
          ),
        );
      }
    }

    const guestLimitError = await ProjectMembersController.getGuestLimitError(teamId, req.body.access_level, subscriptionData);
    if (guestLimitError) {
      return res.status(200).send(guestLimitError);
    }

    // Check if user already exists in the team
    const userExists = await ProjectMembersController.checkIfUserAlreadyExistsInTeam(teamId, req.body.email);
    // Only a counted seat (not a guest-only membership) lets a regular invite skip the seat check.
    const ownerUserExists = await hasCountedSeat(req.user?.owner_id as string, req.body.email);

    // If user exists in the team, check if they're already in the project
    if (userExists && req.body.project_id) {
      // Get the team member information from email
      const teamMemberQuery = `
        SELECT team_member_id, name, email, user_id
        FROM team_member_info_view
        WHERE LOWER(email) = LOWER($1::TEXT) AND team_id = $2::UUID
      `;
      const teamMemberResult = await db.query(teamMemberQuery, [req.body.email.trim(), teamId]);

      if (teamMemberResult.rows.length > 0) {
        const teamMemberInfo = teamMemberResult.rows[0];
        const teamMemberId = teamMemberInfo.team_member_id;

        // Check if already a project member
        const projectMemberExists = await ProjectMembersController.checkIfMemberExists(req.body.project_id, teamMemberId);

        if (projectMemberExists) {
          return res.status(200).send(new ServerResponse(false, null, "User already exists in the project."));
        }

        // A guest-only member given regular access starts taking a seat.
        if (
          req.body.access_level !== "GUEST" &&
          !ownerUserExists &&
          subscriptionData.subscription_type !== "SELF_HOSTED" &&
          subscriptionData.team_member_limit_override !== true &&
          shouldEnforceSeatLimit(subscriptionData)
        ) {
          const currentCount = parseInt(subscriptionData.current_count) || 0;
          const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
          if (currentCount + 1 > effectiveUserLimit) {
            return res.status(200).send(new ServerResponse(false, {
              error_code: "SEAT_LIMIT_EXCEEDED",
              seats_enough: false,
              required_count: currentCount + 1 - effectiveUserLimit,
              current_members: currentCount,
              plan_seat_limit: effectiveUserLimit,
              business_plan_limit: APPSUMO_PLAN_LIMIT,
              is_appsumo_user: subscriptionData.is_ltd === true,
              subscription_type: subscriptionData.subscription_type,
              current_seat_amount: effectiveUserLimit,
            }));
          }
        }

        // User exists in team but not in project - add them to the project
        const projectMemberReq = {
          team_member_id: teamMemberId,
          team_id: teamId,
          project_id: req.body.project_id,
          user_id: sessionUser.id,
          access_level: req.body.access_level || "MEMBER" // Use provided access_level or default to MEMBER
        };
        const data = await ProjectMembersController.createOrInviteMembers(projectMemberReq, sessionUser);

        // Send email invitation to existing team member for the project
        // This ensures they receive an email notification and can access the project
        if (teamMemberInfo.email && teamMemberInfo.name) {
          void sendInvitationEmail(
            true, // isNewMember = true (existing team member, not a new user)
            sessionUser as IPassportSession,
            teamMemberInfo.name, // userNameOrId = name for existing members
            teamMemberInfo.email,
            teamMemberInfo.user_id || teamMemberId, // userId - use team_member_id as fallback if user_id is null
            teamMemberInfo.name, // userName
            req.body.project_id // projectId - this allows them to access the project directly
          ).catch(log_error);
        }

        return res.status(200).send(new ServerResponse(true, data.member));
      }
    }

    // If user exists in team but no project_id provided, return error
    if (userExists) {
      return res.status(200).send(new ServerResponse(false, null, "User already exists in the team."));
    }

    // Handle self-hosted subscriptions differently
    if (isSelfHosted) {
      // Adding as a team member
      const teamMemberReq: { team_id?: string; emails: string[], project_id?: string; role_name?: string; is_admin?: boolean; job_title_id?: string; } = {
        team_id: teamId,
        emails: [req.body.email]
      };

      if (req.body.project_id)
        teamMemberReq.project_id = req.body.project_id;

      // Pass role information for team member creation
      if (req.body.role_name)
        teamMemberReq.role_name = req.body.role_name;
      if (req.body.is_admin !== undefined)
        teamMemberReq.is_admin = req.body.is_admin;
      if (req.body.job_title_id)
        teamMemberReq.job_title_id = req.body.job_title_id;

      const [member] = await TeamMembersController.createOrInviteMembers(teamMemberReq, sessionUser);

      if (!member)
        return res.status(200).send(new ServerResponse(false, null, "Failed to add the member to the project. Please try again."));

      // Adding to the project - use provided access_level or default to MEMBER
      const projectMemberReq = {
        team_member_id: member.team_member_id,
        team_id: teamId,
        project_id: req.body.project_id,
        user_id: sessionUser.id,
        access_level: req.body.access_level || "MEMBER" // Use provided access_level or default to MEMBER
      };
      const data = await ProjectMembersController.createOrInviteMembers(projectMemberReq, sessionUser);
      return res.status(200).send(new ServerResponse(true, data.member));
    }

    if (statusExclude.includes(subscriptionData.subscription_status)) {
      return res.status(200).send(new ServerResponse(false, null, "Unable to add user! Please check your subscription status."));
    }

    // Skip team member seat limit checks for GUEST access level
    // Guests are only counted against guest limits, not team member seat limits
    const isGuest = req.body.access_level === "GUEST";

    if (!isGuest) {
      /**
     * Checks trial user team member limit
     */
      if (subscriptionData.subscription_status === "trialing" && subscriptionData.team_member_limit_override !== true) {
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
          return res.status(200).send(new ServerResponse(false, 
            obj, 
            // `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`
          )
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

      // Skip limit checks if team_member_limit_override is enabled
      if (subscriptionData.team_member_limit_override !== true) {
        // Check Business plan limits first - Business plans override AppSumo lifetime limits
        // A DirectPay checkout hold applies whatever the current plan (e.g. a flat custom plan switching).
        if (!ownerUserExists && (hasPendingCheckoutSeats(subscriptionData) || (!subscriptionData.is_credit && (getPerUserCustomSeats(subscriptionData) > 0 || (!subscriptionData.is_custom && subscriptionData.subscription_status !== "trialing"))))) {
          // if (subscriptionData.subscription_status === "active") {
          //   const response = await updateUsers(subscriptionData.subscription_id, (subscriptionData.quantity + 1));
          //   if (!response.body.subscription_id) return res.status(200).send(new ServerResponse(false, null, response.message || "Unable to add user! Please check your subscription."));
          // }
          const updatedCount = parseInt(subscriptionData.current_count) + 1;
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
            return res.status(200).send(new ServerResponse(
              false,
              obj,
              // isAppSumoUser
              //   ? `Your AppSumo plan includes ${effectiveUserLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`
              //   : `Insufficient seats available. You need ${requiredSeats} more seat${requiredSeats > 1 ? 's' : ''} to add this member. Please upgrade your subscription.`
            ));
          }
        }

        // Check AppSumo lifetime limits - only applies if not on Business plan
        const isBusinessPlan = planLiftsLtdMemberLimit(subscriptionData);
        if (!ownerUserExists && subscriptionData.is_ltd && subscriptionData.current_count && !isBusinessPlan && (parseInt(subscriptionData.current_count) + 1 > parseInt(subscriptionData.ltd_users))) {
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
          return res.status(200).send(new ServerResponse(false, 
            obj, 
            // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`
          ));
        }
      }
    }

    // Adding as a team member
    const teamMemberReq: { team_id?: string; emails: string[], project_id?: string; role_name?: string; is_admin?: boolean; job_title_id?: string; } = {
      team_id: teamId,
      emails: [req.body.email]
    };

    if (req.body.project_id)
      teamMemberReq.project_id = req.body.project_id;

    // Pass role information for team member creation
    if (req.body.role_name)
      teamMemberReq.role_name = req.body.role_name;
    if (req.body.is_admin !== undefined)
      teamMemberReq.is_admin = req.body.is_admin;
    if (req.body.job_title_id)
      teamMemberReq.job_title_id = req.body.job_title_id;

    const [member] = await TeamMembersController.createOrInviteMembers(teamMemberReq, sessionUser);

    if (!member)
      return res.status(200).send(new ServerResponse(false, null, "Failed to add the member to the project. Please try again."));

    // Adding to the project - default to MEMBER access level
    // Adding to the project - respect provided access_level or default to MEMBER
    const projectMemberReq = {
      team_member_id: member.team_member_id,
      team_id: teamId,
      project_id: req.body.project_id,
      user_id: sessionUser.id,
      access_level: req.body.access_level || "MEMBER"
    };
    const data = await ProjectMembersController.createOrInviteMembers(projectMemberReq, sessionUser);
    return res.status(200).send(new ServerResponse(true, data.member));
      });
  }

  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT project_members.id,
             tm.id AS team_member_id,
             tm.user_id,
             (SELECT email FROM team_member_info_view WHERE team_member_info_view.team_member_id = tm.id),
             (SELECT name FROM team_member_info_view WHERE team_member_id = project_members.team_member_id) AS name,
             u.avatar_url,
             jt.name AS job_title
      FROM project_members
             INNER JOIN team_members tm ON project_members.team_member_id = tm.id
             LEFT JOIN job_titles jt ON tm.job_title_id = jt.id
             LEFT JOIN users u ON tm.user_id = u.id
      WHERE project_id = $1
      ORDER BY project_members.created_at DESC;
    `;
    const result = await db.query(q, [req.params.id]);

    result.rows.forEach((a: any) => a.color_code = getColor(a.name));

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  public static async checkIfMemberExists(projectId: string, teamMemberId: string) {
    const q = `SELECT EXISTS(SELECT id FROM project_members WHERE project_id = $1::UUID AND team_member_id = $2::UUID)`;
    const result = await db.query(q, [projectId, teamMemberId]);
    const [data] = result.rows;
    return data.exists;
  }

  @HandleExceptions()
  public static async deleteById(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const projectMemberId = req.params.id;
    const projectId = (req.query.current_project_id || req.body?.project_id) as string | undefined;

    if (projectId) {
      const access = await getProjectAccessForRequest(req, projectId);
      const targetResult = await db.query(
        `
          SELECT
            pal.key AS access_level,
            r.name AS team_role,
            COALESCE(tm.is_guest, FALSE) AS is_guest
          FROM project_members pm
          JOIN project_access_levels pal ON pal.id = pm.project_access_level_id
          JOIN team_members tm ON tm.id = pm.team_member_id
          JOIN roles r ON r.id = tm.role_id
          WHERE pm.id = $1::UUID
          LIMIT 1
        `,
        [projectMemberId]
      );
      const target = targetResult.rows[0] as
        | { access_level: string; team_role: string; is_guest: boolean }
        | undefined;

      if (target) {
        const targetAccess = normalizeProjectAccessLevel(target.access_level);
        const targetTeamRole = normalizeTeamRoleName(target.team_role);
        const isProtectedTeamRole =
          targetTeamRole === TEAM_ROLE_NAMES.OWNER ||
          targetTeamRole === TEAM_ROLE_NAMES.ADMIN;
        const isOtherPm = targetAccess === "PROJECT_MANAGER";

        // PMs cannot remove another PM or a team Owner/Admin.
        if (!access.permissions.assignPm) {
          if (isOtherPm || isProtectedTeamRole) {
            return res.status(403).send(
              new ServerResponse(
                false,
                null,
                "You are not authorized to remove this project member."
              )
            );
          }
        } else if (!hasTeamAdminPrivileges(req.user) && isProtectedTeamRole) {
          // Non-admin with assignPm should not exist, but keep a hard stop.
          return res.status(403).send(
            new ServerResponse(
              false,
              null,
              "You are not authorized to remove this project member."
            )
          );
        }
      }
    }

    const removedMemberLabels = await getProjectMemberLabelsById(req.user, projectMemberId);

    const q = `SELECT remove_project_member($1, $2, $3) AS res;`;
    // Removing a guest's last project row changes whether they count as a seat; serialize it with
    // seat checks (e.g. reactivation) under the owner's seat lock.
    const result = await withTeamSeatLock(req.user?.team_id ?? "", () =>
      db.query(q, [projectMemberId, req.user?.id, req.user?.team_id]));
    const [data] = result.rows;

    logProjectMemberRemoved(req.user, removedMemberLabels);

    const response = data.res;

    if (response?.notification && response?.member_user_id) {
      NotificationsService.sendNotification({
        receiver_socket_id: response.socket_id,
        project: response.project,
        message: response.notification,
        project_color: response.project_color,
        project_id: response.project_id,
        team: response.team,
        team_id: req.user?.team_id as string
      });
    }

    if (response?.project_id) {
      // Their personal Roadmap tabs were deleted by remove_project_member in the same transaction.
      if (response.member_user_id) {
        emitProjectPermissionChanged({
          project_id: response.project_id,
          reason: "member_removed",
          affected_user_ids: [response.member_user_id],
        });
      }
      const event = SocketEvents.PROJECT_UPDATES_AVAILABLE.toString();
      const senderSocketId = req.user?.socket_id as string | undefined;
      if (senderSocketId) {
        IO.getSocketById(senderSocketId)?.emit(event);
      }
      IO.emitToProjectRoom(response.project_id, event, undefined, {
        excludeSocketId: senderSocketId,
      });
    }

    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  // Project Invitation Links Methods

  @HandleExceptions()
  public static async generateProjectInvitationLink(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id, job_title_id, max_usage = null } = req.body;
    let { role_name = 'MEMBER', is_admin = false } = req.body;
    let accessLevel = normalizeProjectAccessLevel(req.body.access_level);
    const teamId = req.user?.team_id;
    const userId = req.user?.id;

    if (!teamId || !userId || !project_id) {
      return res.status(200).send(new ServerResponse(false, null, "Required fields are missing."));
    }

    // PMs may only generate Member/Guest invitation links.
    const access = await getProjectAccessForRequest(req, project_id);
    if (!access.permissions.assignPm) {
      const elevatedError = enforceNonElevatedAccessLevel(accessLevel);
      if (elevatedError) {
        return res.status(elevatedError.status).send(elevatedError.body);
      }
      if (!isMemberOrGuestAccess(accessLevel)) {
        accessLevel = "MEMBER";
      }
      role_name = TEAM_ROLE_NAMES.MEMBER;
      is_admin = false;
    }

    // Check if user has access to the project
    const projectAccessQuery = `
      SELECT p.id, p.name 
      FROM projects p 
      WHERE p.id = $1 AND p.team_id = $2
    `;
    const projectResult = await db.query(projectAccessQuery, [project_id, teamId]);

    if (projectResult.rows.length === 0) {
      return res.status(200).send(new ServerResponse(false, null, "Project not found or access denied."));
    }

    const [project] = projectResult.rows;

    // Check subscription status
    const subscriptionData = await checkTeamSubscriptionStatus(teamId);

    // Handle self-hosted subscriptions - allow link generation
    if (isSelfHostedLicense(subscriptionData)) {
      // Self-hosted can generate links without restrictions
    } else {
      // Check if subscription status is valid
      if (statusExclude.includes(subscriptionData.subscription_status)) {
        return res.status(200).send(new ServerResponse(false, null, "Unable to generate invitation link! Please check your subscription status."));
      }

      // Skip limit checks if team_member_limit_override is enabled
      if (subscriptionData.team_member_limit_override !== true) {
        // Check trial user limit - warn if close to limit (skip for Business plan trials)
        if (subscriptionData.subscription_status === "trialing") {
            const currentTrialMembers = parseInt(subscriptionData.current_count) || 0;
            if (currentTrialMembers >= TRIAL_MEMBER_LIMIT) {
              const obj = {
                error_code: 'SEAT_LIMIT_EXCEEDED',
                seats_enough: false,
                current_members: currentTrialMembers,
                plan_seat_limit: TRIAL_MEMBER_LIMIT,
                business_plan_limit: 25,
                is_appsumo_user: false,
                subscription_type: subscriptionData.subscription_type,
                current_seat_amount: TRIAL_MEMBER_LIMIT,
              };
              return res.status(200).send(new ServerResponse(false, 
                obj, 
                // `Trial users cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please upgrade to add more members.`
              )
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

        // Guest links never take a member seat; they are bounded by the guest limit instead.
        const isGuestLink = accessLevel === "GUEST";
        if (isGuestLink) {
          const guestLimitError = await ProjectMembersController.getGuestLimitError(teamId, accessLevel, subscriptionData);
          if (guestLimitError) return res.status(200).send(guestLimitError);
        }

        // Check seat availability for active subscriptions (Business plans override LTD limits)
        if (!isGuestLink && shouldEnforceSeatLimit(subscriptionData)) {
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
            return res.status(200).send(new ServerResponse(
              false,
              obj,
              // isAppSumoUser
              //   ? `Your AppSumo plan includes ${effectiveUserLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`
              //   : "Insufficient seats available. Please upgrade your subscription before generating invitation links."
            ));
          }
        }

        // Check LTD user limits - only applies if not on Business plan (check both subscription_type and plan_name)
        const isBusinessPlan = planLiftsLtdMemberLimit(subscriptionData);
        if (subscriptionData.is_ltd && subscriptionData.current_count && !isBusinessPlan) {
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
            return res.status(200).send(new ServerResponse(false, 
              obj, 
              // `Your AppSumo plan includes ${ltdLimit} members. Deactivate an inactive member to invite someone new, or upgrade to Business for ${BUSINESS_PLAN_LIMIT} members.`
            ));
          }
        }
      }
    }

    try {
      // Check if an active and non-expired link already exists for this project
      const checkQuery = `
        SELECT id, token, expires_at, created_at, status, access_level
        FROM project_invitation_links
        WHERE project_id = $1 AND status = 'active' AND expires_at > NOW()
        ORDER BY created_at DESC
        LIMIT 1
      `;
      const checkResult = await db.query(checkQuery, [project_id]);

      let invitationLink;
      let message = "Project invitation link generated successfully";

      const activeLink = checkResult.rows[0];
      if (activeLink && normalizeProjectAccessLevel(activeLink.access_level) === accessLevel) {
        invitationLink = activeLink;
        message = "Active invitation link already exists";
      } else {
        if (activeLink) {
          await db.query(
            `UPDATE project_invitation_links SET status = 'revoked', updated_at = NOW() WHERE id = $1`,
            [activeLink.id]
          );
        }

        // Check if there's an inactive or expired link we can reactivate
        const inactiveQuery = `
          SELECT id, token, expires_at, created_at, status
          FROM project_invitation_links
          WHERE project_id = $1 AND (status != 'active' OR expires_at <= NOW())
          ORDER BY created_at DESC
          LIMIT 1
        `;
        const inactiveResult = await db.query(inactiveQuery, [project_id]);

        // Generate a secure token
        const token = crypto.randomBytes(32).toString('hex');

        // Set expiration to 7 days from now
        const expiresAt = new Date();
        expiresAt.setDate(expiresAt.getDate() + 7);

        if (inactiveResult.rows.length > 0) {
          // Update existing inactive link
          const updateQuery = `
            UPDATE project_invitation_links 
            SET token = $2, created_by = $3, expires_at = $4, access_level = $5,
                job_title_id = $6, role_name = $7, is_admin = $8, max_usage = $9,
                status = 'active', usage_count = 0, updated_at = NOW()
            WHERE id = $1
            RETURNING id, token, expires_at, created_at
          `;

          const result = await db.query(updateQuery, [
            inactiveResult.rows[0].id, token, userId, expiresAt, accessLevel,
            job_title_id, role_name, is_admin, max_usage
          ]);

          invitationLink = result.rows[0];
          message = "Project invitation link generated successfully";
        } else {
          // Create new invitation link
          const insertQuery = `
            INSERT INTO project_invitation_links (
              project_id, team_id, token, created_by, expires_at, 
              access_level, job_title_id, role_name, is_admin, max_usage
            ) 
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
            RETURNING id, token, expires_at, created_at
          `;

          const result = await db.query(insertQuery, [
            project_id, teamId, token, userId, expiresAt,
            accessLevel, job_title_id, role_name, is_admin, max_usage
          ]);

          invitationLink = result.rows[0];
        }
      }

      const isReusedLink = invitationLink === activeLink;
      if (!isReusedLink) {
        logTeamEvent(
          req.user,
          AUDIT_EVENT_TYPE.INVITATION_LINK_CREATED.id,
          `Created an invitation link for project "${project.name}" (access: ${accessLevel}, expires in 7 days)`
        );
      }

      // Generate the full invitation URL
      const baseUrl = process.env.FRONTEND_URL || 'http://localhost:4200';
      const invitationUrl = `${baseUrl}/invite/project/${invitationLink.token}`;

      return res.status(200).send(new ServerResponse(true, {
        ...invitationLink,
        invitation_url: invitationUrl,
        project_name: project.name,
        expires_in_days: 7
      }, message));

    } catch (error) {
      console.error('Error generating project invitation link:', error);
      return res.status(200).send(new ServerResponse(false, null, "Failed to generate invitation link. Please try again."));
    }
  }

  @HandleExceptions()
  public static async validateProjectInvitationLink(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { token } = req.params;

    if (!token) {
      return res.status(200).send(new ServerResponse(false, null, "Invalid invitation link."));
    }

    try {
      const q = `SELECT * FROM validate_invitation_link($1, 'project')`;
      const result = await db.query(q, [token]);
      const [validation] = result.rows;

      if (!validation.is_valid) {
        return res.status(200).send(new ServerResponse(false, null, validation.error_message));
      }

      // Get project and team information
      const projectQuery = `
        SELECT p.id, p.name, p.color_code, t.name as team_name, u.name as owner_name
        FROM projects p
        JOIN teams t ON p.team_id = t.id
        JOIN users u ON t.user_id = u.id
        WHERE p.id = $1
      `;
      const projectResult = await db.query(projectQuery, [validation.project_id]);
      const [project] = projectResult.rows;

      return res.status(200).send(new ServerResponse(true, {
        project,
        invitation: {
          expires_at: validation.expires_at,
          access_level: validation.access_level,
          job_title_id: validation.job_title_id,
          role_name: validation.role_name,
          is_admin: validation.is_admin
        }
      }));

    } catch (error) {
      console.error('Error validating project invitation link:', error);
      return res.status(200).send(new ServerResponse(false, null, "Failed to validate invitation link."));
    }
  }

  /** Invite-link answer for someone already on the project: switch them to its team. */
  private static async sendAlreadyProjectMember(
    res: IWorkLenzResponse,
    userId: string | undefined,
    teamId: string,
    projectId: string,
  ): Promise<IWorkLenzResponse> {
    if (userId) {
      await db.query(`SELECT set_active_team($1, $2)`, [userId, teamId]);
    }
    return res
      .status(200)
      .send(new ServerResponse(true, { team_id: teamId, project_id: projectId }, "You are already a member of this project."));
  }

  @HandleExceptions()
  public static async acceptProjectInvitationByLink(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { token } = req.params;
    const { name, email } = req.body;
    const userId = req.user?.id;

    if (!token || !name || !email) {
      return res.status(200).send(new ServerResponse(false, null, "Required fields are missing."));
    }

    try {
      // Validate the invitation link
      const validationQuery = `SELECT * FROM validate_invitation_link($1, 'project')`;
      const validationResult = await db.query(validationQuery, [token]);
      const [validation] = validationResult.rows;

      if (!validation.is_valid) {
        return res.status(200).send(new ServerResponse(false, null, validation.error_message));
      }

      const teamId = validation.team_id;
      const projectId = validation.project_id;

      // Seat check and insert under the owner's seat lock.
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

      // Check if user already exists in the team
      let teamMemberId = null;
      let userExistsInTeam = false;

      if (userId) {
        const existingMemberQuery = `
          SELECT id FROM team_members 
          WHERE user_id = $1 AND team_id = $2
        `;
        const existingResult = await db.query(existingMemberQuery, [userId, teamId]);
        if (existingResult.rows.length > 0) {
          teamMemberId = existingResult.rows[0].id;
          userExistsInTeam = true;
        }
      }

      // Check if email already exists in the team
      if (!teamMemberId) {
        const emailExistsQuery = `
          SELECT team_member_id FROM team_member_info_view 
          WHERE email = $1 AND team_id = $2
        `;
        const emailResult = await db.query(emailExistsQuery, [email, teamId]);
        if (emailResult.rows.length > 0) {
          teamMemberId = emailResult.rows[0].team_member_id;
          userExistsInTeam = true;
        }
      }

      // Guest links never take a member seat; they are bounded by the guest limit instead.
      const isGuestLink = normalizeProjectAccessLevel(validation.access_level) === "GUEST";

      // Seats this join adds. A regular link needs a seat unless the email already holds a counted
      // one under the owner; a guest-only membership (here or in another team) does not count.
      // Someone already on the project gets no new access, so answer before any seat or limit
      // check: a full team must not turn them away.
      if (teamMemberId && (await ProjectMembersController.checkIfMemberExists(projectId, teamMemberId))) {
        return ProjectMembersController.sendAlreadyProjectMember(res, userId, teamId, projectId);
      }

      let incrementBy = 0;
      if (isGuestLink) {
        const userExists = await ProjectMembersController.checkIfUserAlreadyExists(owner.owner_id, email);
        if (!userExistsInTeam && !userExists) incrementBy = 1;
      } else if (!(await hasCountedSeat(owner.owner_id, email))) {
        incrementBy = 1;
      }

      // Check subscription status for the target team
      const subscriptionData = await checkTeamSubscriptionStatus(teamId);

      // Handle self-hosted subscriptions
      if (isSelfHostedLicense(subscriptionData)) {
        // Self-hosted can accept invitations without restrictions
      } else {
        // Check if subscription status is valid
        if (statusExclude.includes(subscriptionData.subscription_status)) {
          return res.status(200).send(new ServerResponse(false, null, "Unable to join project! Please check team subscription status."));
        }

        // Skip limit checks if team_member_limit_override is enabled
        if (subscriptionData.team_member_limit_override !== true) {
          // Check the target team's own membership: the invitee may already be active in another
          // team of this owner and still be new here.
          if (isGuestLink && !userExistsInTeam) {
            const guestLimitError = await ProjectMembersController.getGuestLimitError(teamId, "GUEST", subscriptionData);
            if (guestLimitError) return res.status(200).send(guestLimitError);
          }

          // Check seat availability for active subscriptions (Business plans override LTD limits)
          if (!isGuestLink && shouldEnforceSeatLimit(subscriptionData)) {
            const updatedCount = parseInt(subscriptionData.current_count) + incrementBy;
            const effectiveUserLimit = getTeamMemberSeatLimit(subscriptionData);
            const requiredSeats = updatedCount - effectiveUserLimit;
            if (updatedCount > effectiveUserLimit) {
              const obj = {
                seats_enough: false,
                required_count: requiredSeats,
                current_seat_amount: effectiveUserLimit
              };
              return res.status(200).send(new ServerResponse(false, obj, `Insufficient seats available. The team needs ${requiredSeats} more seat${requiredSeats > 1 ? 's' : ''} to add you. Please ask the team owner to upgrade.`));
            }
          }

          // Check LTD user limits - only applies if not on Business plan
          // Business plans (via ANNUAL_BUSINESS subscription type OR plan_name containing "business") override LTD limits
          const isBusinessPlanProjectLink = planLiftsLtdMemberLimit(subscriptionData);

          if (incrementBy > 0 && subscriptionData.is_ltd && subscriptionData.current_count && !isBusinessPlanProjectLink) {
            const currentCount = parseInt(subscriptionData.current_count) || 0;
            const ltdLimit = parseInt(subscriptionData.ltd_users) || 0;
            if (currentCount + incrementBy > ltdLimit) {
              return res.status(200).send(new ServerResponse(false, null, "Cannot exceed the maximum number of lifetime users. Please ask the team owner to upgrade."));
            }
          }

          // Check trial member limit
          if (subscriptionData.subscription_status === "trialing") {
            const currentTrialMembers = parseInt(subscriptionData.current_count) || 0;
            if (currentTrialMembers + incrementBy > TRIAL_MEMBER_LIMIT) {
              return res.status(200).send(new ServerResponse(false, null, `Trial teams cannot exceed ${TRIAL_MEMBER_LIMIT} team members. Please ask the team owner to upgrade.`));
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
      }

      // If user doesn't exist in team, create team member first
      if (!teamMemberId) {
        const memberData = {
          team_id: teamId,
          emails: [email],
          names: [name],
          job_title_id: validation.job_title_id,
          role_name: validation.role_name,
          is_admin: validation.is_admin,
          user_id: userId
        };

        const mockUser: IPassportSession = {
          id: owner.id,
          name: owner.name,
          team_id: teamId,
          team_name: owner.team_name,
          owner_id: owner.owner_id
        } as IPassportSession;

        const newMembers = await TeamMembersController.createOrInviteMembers(memberData, mockUser);
        if (newMembers && newMembers.length > 0) {
          teamMemberId = newMembers[0].team_member_id;
        }
      }

      if (!teamMemberId) {
        return res.status(200).send(new ServerResponse(false, null, "Failed to create team member."));
      }

      // Check if already a project member
      const existingProjectMemberQuery = `
        SELECT id FROM project_members 
        WHERE team_member_id = $1 AND project_id = $2
      `;
      const existingProjectResult = await db.query(existingProjectMemberQuery, [teamMemberId, projectId]);

      if (existingProjectResult.rows.length > 0) {
        return ProjectMembersController.sendAlreadyProjectMember(res, userId, teamId, projectId);
      }

      // Add to project
      const projectMemberData = {
        team_member_id: teamMemberId,
        team_id: teamId,
        project_id: projectId,
        user_id: userId,
        access_level: validation.access_level
      };

      const projectMemberResult = await ProjectMembersController.createOrInviteMembers(projectMemberData);

      // Record the invitation link usage
      if (projectMemberResult) {
        const usageQuery = `
          INSERT INTO invitation_link_usage (
            project_invitation_link_id, user_id, team_member_id, project_member_id,
            email, name, ip_address, user_agent
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `;

        const ipAddress = req.ip || req.connection?.remoteAddress;
        const userAgent = req.get('User-Agent');

        await db.query(usageQuery, [
          validation.link_id, userId, teamMemberId, projectMemberResult.member?.id,
          email, name, ipAddress, userAgent
        ]);

        // Set the joined team as active for the user
        if (userId) {
          const setActiveTeamQuery = `SELECT set_active_team($1, $2)`;
          await db.query(setActiveTeamQuery, [userId, teamId]);
        }

        // The joining user may not belong to the workspace yet, so it's resolved from the team owner.
        const workspace = await resolveOrganizationIdForUserId(owner.id, teamId);
        if (workspace) {
          const projectNameResult = await db.query(`SELECT name FROM projects WHERE id = $1`, [projectId]);
          logAuditEvent({
            organizationId: workspace.organizationId,
            teamId,
            actor: { userId: userId || null, name: name || email },
            eventType: AUDIT_EVENT_TYPE.MEMBER_JOINED.id,
            description: `${name || email} joined project "${projectNameResult.rows[0]?.name ?? projectId}" using an invitation link`,
          });
        }
      }

      return res.status(200).send(new ServerResponse(true, { team_id: teamId, project_id: projectId, member: projectMemberResult }, "Successfully joined the project!"));
      });

    } catch (error) {
      console.error('Error accepting project invitation:', error);
      return res.status(200).send(new ServerResponse(false, null, "Failed to join project. Please try again."));
    }
  }

  // Guest Members Management Endpoints
  public static async getGuestMembers(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    try {
      const teamId = req.user?.team_id;
      if (!teamId) {
        return res.status(200).send(
          new ServerResponse(false, null, "Team not found in session")
        );
      }

      // Verify user is admin/owner
      const isAuthorized = hasTeamAdminPrivileges(req.user);
      if (!isAuthorized) {
        return res.status(200).send(
          new ServerResponse(false, null, "Unauthorized. Admin access required.")
        );
      }

      // Get pagination parameters
      const current = parseInt(req.query.current as string) || 1;
      const pageSize = parseInt(req.query.page_size as string) || 20;
      const rawField = (req.query.field as string) || 'name';
      const rawOrder = ((req.query.order as string) || 'asc').toUpperCase();
      const search = (req.query.search as string) || '';

      // Validate pagination
      if (current < 1 || pageSize < 1 || pageSize > 100) {
        return res.status(200).send(
          new ServerResponse(false, null, "Invalid pagination parameters")
        );
      }

      const allowedFields = new Set(['name', 'email', 'projects_count', 'team_access']);
      const field = allowedFields.has(rawField) ? rawField : 'name';
      const order = rawOrder === 'DESC' ? 'DESC' : 'ASC';

      const sortColumnMap: Record<string, string> = {
        name: 'g.name',
        email: 'g.email',
        projects_count: 'projects_count',
        team_access: 'team_access',
      };

      const sortColumn = sortColumnMap[field] || 'g.name';

      // Calculate offset
      const offset = (current - 1) * pageSize;
      const searchTerm = `%${search}%`;

      // Fetch guest members with aggregated project counts and project names.
      // Use team_member_info_view so invited guests without a linked user row still appear.
      // The guest_tms CTE resolves the filtered set of guest team members once; the
      // outer query aggregates their projects for the current page, while total_count
      // is a scalar subquery over the (un-paginated) CTE so it isn't affected by LIMIT/OFFSET.
      const query = `
        WITH guest_tms AS (
          SELECT DISTINCT
            tm.id AS team_member_id,
            u.id AS user_id,
            COALESCE(u.name, tmi.name) AS name,
            COALESCE(u.email, tmi.email) AS email,
            COALESCE(u.avatar_url, tmi.avatar_url) AS avatar_url,
            u.last_active
          FROM project_members pm
          JOIN team_members tm ON pm.team_member_id = tm.id
          LEFT JOIN users u ON tm.user_id = u.id
          JOIN team_member_info_view tmi ON tm.id = tmi.team_member_id
          JOIN projects p ON pm.project_id = p.id
          JOIN teams t ON p.team_id = t.id
          JOIN project_access_levels pal ON pm.project_access_level_id = pal.id
          WHERE t.id = $1
            AND pal.key = 'GUEST'
            AND (
              COALESCE(u.name, tmi.name) ILIKE $2
              OR COALESCE(u.email, tmi.email) ILIKE $2
            )
        )
        SELECT
          g.team_member_id AS id,
          g.user_id,
          g.name,
          g.email,
          COUNT(DISTINCT p.id) AS projects_count,
          STRING_AGG(DISTINCT p.name, ', ') AS project_names,
          MIN(p.name) AS project_name,
          MIN(pal.key) AS team_access,
          g.avatar_url,
          BOOL_OR(tm.active) AS active,
          CASE WHEN g.last_active > NOW() - INTERVAL '5 minutes'
            THEN true ELSE false END AS is_online,
          MAX(pm.created_at) AS created_at,
          (SELECT COUNT(*) FROM guest_tms) AS total_count
        FROM guest_tms g
        JOIN project_members pm ON pm.team_member_id = g.team_member_id
        JOIN team_members tm ON tm.id = g.team_member_id
        JOIN projects p ON pm.project_id = p.id
        JOIN project_access_levels pal ON pm.project_access_level_id = pal.id
        WHERE pal.key = 'GUEST'
        GROUP BY g.team_member_id, g.user_id, g.name, g.email, g.avatar_url, g.last_active
        ORDER BY ${sortColumn} ${order}, g.name ASC
        LIMIT $3 OFFSET $4
      `;

      const result = await db.query(query, [teamId, searchTerm, pageSize, offset]);

      const total = parseInt(result.rows[0]?.total_count, 10) || 0;
      const data = result.rows.map(({ total_count, ...row }) => row);

      return res.status(200).send(
        new ServerResponse(true, {
          total,
          data
        }, "Guest members retrieved successfully")
      );
    } catch (error) {
      console.error('Error fetching guest members:', error);
      return res.status(200).send(
        new ServerResponse(false, null, "Failed to fetch guest members")
      );
    }
  }

  public static async toggleGuestStatus(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    try {
      const guestMemberId = req.params.id;
      const teamId = req.user?.team_id;

      if (!teamId || !guestMemberId) {
        return res.status(200).send(
          new ServerResponse(false, null, "Invalid parameters")
        );
      }

      const resolution = await ProjectMembersController.resolveAuthorizedGuestMemberId(
        req.user?.id, teamId, guestMemberId
      );
      if (resolution.error) {
        return res.status(200).send(new ServerResponse(false, null, resolution.error));
      }
      const resolvedTeamMemberId = resolution.teamMemberId;

      const currentStatusQuery = `
        SELECT active
        FROM team_members
        WHERE id = $1
      `;
      const currentStatusResult = await db.query(currentStatusQuery, [resolvedTeamMemberId]);
      const currentStatus = currentStatusResult.rows[0]?.active;

      if (currentStatus === false) {
        const guestLimitInfo = await getGuestSeatLimit(teamId);
        if (guestLimitInfo.guest_limit !== -1 && guestLimitInfo.current_guest_count + 1 > guestLimitInfo.guest_limit) {
          return res.status(200).send(
            new ServerResponse(
              false,
              {
                error_code: 'GUEST_LIMIT_EXCEEDED',
                guests_enough: false,
                current_guests: guestLimitInfo.current_guest_count,
                plan_guest_limit: guestLimitInfo.guest_limit,
                plan_tier: guestLimitInfo.plan_tier,
                upgrade_required: true,
                message: guestLimitInfo.error_message,
              },
              guestLimitInfo.error_message || 'Guest limit reached. Deactivate an active guest before reactivating another one.'
            )
          );
        }
      }

      const query = `
        UPDATE team_members
        SET active = NOT active, updated_at = NOW()
        WHERE id = $1
        RETURNING active
      `;

      const result = await db.query(query, [resolvedTeamMemberId]);
      if (result.rows.length === 0) {
        return res.status(200).send(
          new ServerResponse(false, null, "Guest member not found")
        );
      }

      const newStatus = result.rows[0].active;
      await logTeamMemberEvent(
        req.user,
        newStatus ? AUDIT_EVENT_TYPE.MEMBER_ACTIVATED.id : AUDIT_EVENT_TYPE.MEMBER_DEACTIVATED.id,
        resolvedTeamMemberId,
        (memberLabel) => `${newStatus ? "Activated" : "Deactivated"} guest ${memberLabel}`
      );
      return res.status(200).send(
        new ServerResponse(true, { active: newStatus }, 
          newStatus ? "Guest member activated successfully" : "Guest member deactivated successfully")
      );
    } catch (error) {
      console.error('Error toggling guest status:', error);
      return res.status(200).send(
        new ServerResponse(false, null, "Failed to update guest member status")
      );
    }
  }

  public static async deleteGuest(req: IWorkLenzRequest, res: IWorkLenzResponse) {
    try {
      const guestMemberId = req.params.id;
      const teamId = req.user?.team_id;

      if (!teamId || !guestMemberId) {
        return res.status(200).send(
          new ServerResponse(false, null, "Invalid parameters")
        );
      }

      const resolution = await ProjectMembersController.resolveAuthorizedGuestMemberId(
        req.user?.id, teamId, guestMemberId
      );
      if (resolution.error) {
        return res.status(200).send(new ServerResponse(false, null, resolution.error));
      }
      const resolvedTeamMemberId = resolution.teamMemberId;
      const guestBefore = await captureTeamMember(req.user, resolvedTeamMemberId);

      const query = `
        DELETE FROM project_members
        WHERE team_member_id = $1
          AND project_access_level_id = (
            SELECT id FROM project_access_levels WHERE key = 'GUEST'
          )
        RETURNING id, project_id
      `;

      // Removing guest rows changes whether the member counts as a seat, so it takes the owner's
      // seat lock: a reactivation's seat check and its update cannot straddle the delete.
      const result = await withTeamSeatLock(teamId, async () => {
        const client = await db.pool.connect();
        try {
          await client.query("BEGIN");
          const deleted = await client.query(query, [resolvedTeamMemberId]);
          // A separate statement, run after the delete: it also sees a personal Roadmap tab that
          // was being created while the delete waited for that transaction's lock.
          if (deleted.rows.length) {
            await client.query(
              `DELETE FROM project_saved_views
               WHERE created_by = (SELECT user_id FROM team_members WHERE id = $1)
                 AND project_id = ANY($2::UUID[])
                 AND base_view = 'roadmap'
                 AND visibility = 'personal'`,
              [resolvedTeamMemberId, deleted.rows.map((row: { project_id: string }) => row.project_id)]
            );
          }
          await client.query("COMMIT");
          return deleted;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      });
      if (result.rows.length === 0) {
        return res.status(200).send(
          new ServerResponse(false, null, "Guest member not found")
        );
      }

      logTeamEvent(
        req.user,
        AUDIT_EVENT_TYPE.MEMBER_REMOVED.id,
        `Removed guest ${guestBefore?.label || "a guest"} from all projects`
      );

      return res.status(200).send(
        new ServerResponse(true, null, "Guest member deleted successfully")
      );
    } catch (error) {
      console.error('Error deleting guest member:', error);
      return res.status(200).send(
        new ServerResponse(false, null, "Failed to delete guest member")
      );
    }
  }

  // Resolves a guest row id (either a project_members.id or a team_members.id) to its
  // canonical team_members.id, and verifies the requesting user may act on it. Shared by
  // toggleGuestStatus and deleteGuest so the id-resolution and authorization logic can't drift.
  private static async resolveAuthorizedGuestMemberId(
    userId: string | undefined,
    teamId: string,
    guestMemberId: string
  ): Promise<{ teamMemberId: string; error?: undefined } | { teamMemberId?: undefined; error: string }> {
    const teamMemberIdQuery = `
      SELECT tm.id AS team_member_id
      FROM team_members tm
      WHERE tm.id = $1
         OR EXISTS (
           SELECT 1
           FROM project_members pm
           WHERE pm.id = $1
             AND pm.team_member_id = tm.id
             AND pm.project_access_level_id = (
               SELECT id FROM project_access_levels WHERE key = 'GUEST'
             )
         )
      LIMIT 1
    `;
    const teamMemberResult = await db.query(teamMemberIdQuery, [guestMemberId]);
    const resolvedTeamMemberId = teamMemberResult.rows[0]?.team_member_id;

    if (!resolvedTeamMemberId) {
      return { error: "Guest member not found" };
    }

    const isAuthorized = await ProjectMembersController.verifyGuestMemberAccess(userId, teamId, resolvedTeamMemberId);
    if (!isAuthorized) {
      return { error: "Unauthorized" };
    }

    return { teamMemberId: resolvedTeamMemberId };
  }

  // Helper method to verify guest member access
  private static async verifyGuestMemberAccess(userId: string | undefined, teamId: string, guestMemberId: string): Promise<boolean> {
    if (!userId) return false;

    const query = `
      SELECT 1
      FROM team_members actor_tm
      JOIN roles actor_role ON actor_role.id = actor_tm.role_id
      WHERE actor_tm.user_id = $1
        AND actor_tm.team_id = $2
        AND actor_tm.active = true
        AND (actor_role.owner = TRUE OR actor_role.admin_role = TRUE)
        AND EXISTS (
          SELECT 1
          FROM project_members pm
          JOIN team_members target_tm ON target_tm.id = pm.team_member_id
          WHERE (
            pm.id = $3::UUID
            OR target_tm.id = $3::UUID
          )
            AND pm.project_access_level_id = (
              SELECT id FROM project_access_levels WHERE key = 'GUEST'
            )
            AND target_tm.team_id = $2
        )
      LIMIT 1
    `;

    const result = await db.query(query, [userId, teamId, guestMemberId]);
    return result.rows.length > 0;
  }

  @HandleExceptions()
  public static async revokeProjectInvitationLink(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id } = req.body;
    const teamId = req.user?.team_id;
    const userId = req.user?.id;

    if (!teamId || !userId || !project_id) {
      return res.status(200).send(new ServerResponse(false, null, "Required fields are missing."));
    }

    // Check if user has access to the project
    const projectAccessQuery = `
      SELECT id, name FROM projects
      WHERE id = $1 AND team_id = $2
    `;
    const projectResult = await db.query(projectAccessQuery, [project_id, teamId]);

    if (projectResult.rows.length === 0) {
      return res.status(200).send(new ServerResponse(false, null, "Project not found or access denied."));
    }

    try {
      const q = `
        UPDATE project_invitation_links 
        SET status = 'revoked', updated_at = NOW()
        WHERE project_id = $1 AND status = 'active'
        RETURNING id
      `;

      const result = await db.query(q, [project_id]);

      if (result.rows.length === 0) {
        return res.status(200).send(new ServerResponse(false, null, "No active invitation link found."));
      }

      logTeamEvent(
        req.user,
        AUDIT_EVENT_TYPE.INVITATION_LINK_REVOKED.id,
        `Revoked the invitation link for project "${projectResult.rows[0].name}"`
      );

      return res.status(200).send(new ServerResponse(true, null, "Project invitation link has been deactivated."));

    } catch (error) {
      console.error('Error revoking project invitation link:', error);
      return res.status(200).send(new ServerResponse(false, null, "Failed to deactivate invitation link."));
    }
  }

  @HandleExceptions()
  public static async getProjectInvitationLinkStatus(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { project_id } = req.query;
    const teamId = req.user?.team_id;

    if (!teamId || !project_id) {
      return res.status(200).send(new ServerResponse(false, null, "Required fields are missing."));
    }

    // Check if user has access to the project
    const projectAccessQuery = `
      SELECT id, name FROM projects 
      WHERE id = $1 AND team_id = $2
    `;
    const projectResult = await db.query(projectAccessQuery, [project_id, teamId]);

    if (projectResult.rows.length === 0) {
      return res.status(200).send(new ServerResponse(false, null, "Project not found or access denied."));
    }

    const [project] = projectResult.rows;

    try {
      const q = `
        SELECT id, token, expires_at, status, usage_count, max_usage, created_at, access_level
        FROM project_invitation_links
        WHERE project_id = $1 AND status = 'active'
        ORDER BY created_at DESC
        LIMIT 1
      `;

      const result = await db.query(q, [project_id]);

      if (result.rows.length === 0) {
        return res.status(200).send(new ServerResponse(true, {
          has_active_link: false,
          project_name: project.name
        }));
      }

      const [link] = result.rows;
      const baseUrl = process.env.FRONTEND_URL || 'http://localhost:4200';
      const invitationUrl = `${baseUrl}/invite/project/${link.token}`;

      return res.status(200).send(new ServerResponse(true, {
        has_active_link: true,
        invitation_url: invitationUrl,
        expires_at: link.expires_at,
        usage_count: link.usage_count,
        max_usage: link.max_usage,
        created_at: link.created_at,
        access_level: link.access_level,
        project_name: project.name
      }));

    } catch (error) {
      console.error('Error getting project invitation link status:', error);
      return res.status(200).send(new ServerResponse(false, null, "Failed to get invitation link status."));
    }
  }
}
