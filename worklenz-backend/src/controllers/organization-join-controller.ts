import { PoolClient } from "pg";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";
import HandleExceptions from "../decorators/handle-exceptions";
import { ServerResponse } from "../models/server-response";
import { NotificationsService } from "../services/notifications/notifications.service";
import { reevaluateDowngradeAfterInvitationAccepted } from "../services/plan-downgrade-service";
import { sendEmail } from "../shared/email";
import { escapeEmailHtml, toEmailHtml } from "../shared/email-text";
import { getFrontendBaseUrl } from "../shared/email-verification";
import { isInviteFirstSignupEnabled } from "../shared/registration-context";
import { log_error, sanitizePlainText } from "../shared/utils";
import TeamMembersController from "./team-members-controller";
import WorklenzControllerBase from "./worklenz-controller-base";

interface IDiscoveredOrganization {
  organization_id: string;
  organization_name: string;
  join_policy: string;
  member_count: number;
  request_pending: boolean;
  /** An admin declined a request recently; a new one is not accepted yet. */
  request_declined?: boolean;
}

interface IPendingInvitation {
  team_member_id: string;
  team_id: string;
  organization_id: string | null;
  team_name: string;
  team_owner: string | null;
}

interface IDecision {
  status: number;
  response: ServerResponse<unknown>;
}

/** The parts of a controller answer the approval reads. */
interface ICapturedBody {
  done?: boolean;
  message?: string | null;
  body?: unknown;
}

const normalizeEmail = (email: unknown): string => String(email ?? "").trim().toLowerCase();

const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** How long after a rejection the same person has to wait before asking again. */
const REJECTION_COOLDOWN_DAYS = 7;

/**
 * Runs an existing controller action and returns what it would have sent, so the join approval
 * reuses the member-invite path (seat limits, trial limits, notifications) instead of copying it.
 */
async function runAndCapture(
  action: (req: IWorkLenzRequest, res: IWorkLenzResponse) => Promise<unknown>,
  req: IWorkLenzRequest,
): Promise<{ status: number; body: ICapturedBody | null }> {
  return new Promise(resolve => {
    let status = 200;
    const fake = {
      status(code: number) {
        status = code;
        return fake;
      },
      send(body: ICapturedBody) {
        resolve({ status, body });
        return fake;
      },
      json(body: ICapturedBody) {
        resolve({ status, body });
        return fake;
      },
    } as unknown as IWorkLenzResponse;
    action(req, fake).then(() => resolve({ status, body: null })).catch(error => {
      log_error(error);
      resolve({ status: 500, body: null });
    });
  });
}

async function recentlyDeclinedBy(
  userId: string | undefined,
  client: Pick<PoolClient, "query"> = db as unknown as Pick<PoolClient, "query">,
): Promise<Set<string>> {
  const result = await client.query(
    `SELECT organization_id
     FROM organization_join_requests
     WHERE user_id = $1
       AND status = 'REJECTED'
       AND decided_at > CURRENT_TIMESTAMP - make_interval(days => $2);`,
    [userId, REJECTION_COOLDOWN_DAYS],
  );
  return new Set(result.rows.map(row => row.organization_id as string));
}

/** "Join your team": what a signed-in user with a verified company email can do. */
export default class OrganizationJoinController extends WorklenzControllerBase {
  /**
   * What account setup offers instead of a new workspace: invitations sent to the user's verified
   * email, and organizations they may ask to join because of its domain.
   */
  @HandleExceptions()
  public static async discover(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const user = await db.query(
      "SELECT (email_verified_at IS NOT NULL) AS email_verified FROM users WHERE id = $1;",
      [req.user?.id],
    );
    const result = await db.query("SELECT discover_organizations_for_user($1) AS organizations;", [req.user?.id]);
    const declined = await recentlyDeclinedBy(req.user?.id);
    const pending: IPendingInvitation[] = isInviteFirstSignupEnabled()
      ? (await db.query("SELECT * FROM pending_signup_invitations($1);", [req.user?.id])).rows
      : [];
    // Someone who is already invited does not need to ask.
    const invitedTo = new Set(pending.map(invitation => invitation.organization_id));
    const organizations = ((result.rows[0]?.organizations ?? []) as IDiscoveredOrganization[])
      .filter(org => !invitedTo.has(org.organization_id))
      .map(org => ({ ...org, request_declined: declined.has(org.organization_id) }));
    const invitations = pending.map(({ team_member_id, team_name, team_owner }) => ({
      team_member_id, team_name, team_owner,
    }));
    return res.status(200).send(
      new ServerResponse(true, { email_verified: user.rows[0]?.email_verified === true, invitations, organizations }),
    );
  }

  /** Joins the team of an invitation returned by discover(), which also finishes account setup. */
  @HandleExceptions()
  public static async acceptInvitation(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const teamMemberId = req.body?.team_member_id;
    let teamId: string | null = null;
    if (isInviteFirstSignupEnabled() && typeof teamMemberId === "string" && UUID_PATTERN.test(teamMemberId)) {
      // The database checks again that the invitation is addressed to this user's verified email.
      const result = await db.query("SELECT accept_signup_invitation($1, $2) AS team_id;", [req.user?.id, teamMemberId]);
      teamId = result.rows[0]?.team_id ?? null;
    }
    if (!teamId)
      return res
        .status(200)
        .send(new ServerResponse(false, { code: "NOT_AVAILABLE" }, "This invitation is no longer available."));

    await reevaluateDowngradeAfterInvitationAccepted(teamId);
    return res.status(200).send(new ServerResponse(true, { team_id: teamId }));
  }

  /** Creates a join request for an organization returned by discover(). */
  @HandleExceptions()
  public static async requestToJoin(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const organizationId = req.body?.organization_id;
    if (typeof organizationId !== "string")
      return res.status(200).send(new ServerResponse(false, null, "Organization is required."));

    // Always re-derive eligibility on the server; never trust that the client only offered valid ones.
    const discovered = await db.query("SELECT discover_organizations_for_user($1) AS organizations;", [req.user?.id]);
    const match = ((discovered.rows[0]?.organizations ?? []) as IDiscoveredOrganization[]).find(
      org => org.organization_id === organizationId,
    );
    if (!match)
      return res
        .status(200)
        .send(new ServerResponse(false, { code: "NOT_AVAILABLE" }, "This workspace is not available for your email address."));
    if (match.request_pending)
      return res.status(200).send(new ServerResponse(true, null, "Your request is already waiting for approval."));

    const outcome = await this.saveRequest(organizationId, req.user?.id as string);
    if (outcome.status === "DECLINED")
      return res
        .status(200)
        .send(new ServerResponse(false, { code: "RECENTLY_DECLINED" }, "Your last request was declined. You can ask again in a few days."));
    if (outcome.status === "PENDING")
      return res.status(200).send(new ServerResponse(true, null, "Your request is already waiting for approval."));

    void this.notifyAdmins(organizationId, req.user?.name ?? "", outcome.email);
    return res.status(200).send(new ServerResponse(true, null, "Request sent. An admin will review it."));
  }

  /**
   * Checks the cooldown and saves the request, one submission per person and organization at a time.
   * Otherwise a slow submission could pass the check, and be saved after a parallel one was already
   * declined.
   */
  private static async saveRequest(
    organizationId: string,
    userId: string,
  ): Promise<{ status: "CREATED" | "PENDING" | "DECLINED"; email: string }> {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0));", [`join-request:${organizationId}:${userId}`]);
      const declined = (await recentlyDeclinedBy(userId, client)).has(organizationId);
      const inserted = declined
        ? null
        : await client.query(
            `INSERT INTO organization_join_requests (organization_id, user_id, email)
             SELECT $1, id, email FROM users WHERE id = $2
             ON CONFLICT DO NOTHING
             RETURNING email;`,
            [organizationId, userId],
          );
      await client.query("COMMIT");
      if (declined) return { status: "DECLINED", email: "" };
      const email = inserted?.rows[0]?.email as string | undefined;
      return email ? { status: "CREATED", email } : { status: "PENDING", email: "" };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /** Tells owners and admins in the app and by email, so it is noticed without outbound email too. */
  private static async notifyAdmins(organizationId: string, requesterName: string, requesterEmail: string) {
    try {
      const admins = await db.query(
        `SELECT DISTINCT ON (u.id) u.id, u.email, tm.team_id
         FROM team_members tm
                  JOIN roles r ON r.id = tm.role_id
                  JOIN teams t ON t.id = tm.team_id
                  JOIN users u ON u.id = tm.user_id
         WHERE t.organization_id = $1
           AND tm.active IS TRUE
           AND (r.owner IS TRUE OR (r.admin_role IS TRUE AND r.name = 'Admin'))
         ORDER BY u.id, (tm.team_id = u.active_team) DESC
         LIMIT 10;`,
        [organizationId],
      );
      if (!admins.rows.length) return;
      const name = sanitizePlainText(requesterName);
      const email = sanitizePlainText(requesterEmail);

      for (const admin of admins.rows) {
        await NotificationsService.createNotification({
          userId: admin.id,
          teamId: admin.team_id,
          message: `<b>${name}</b> (${email}) asked to join your workspace`,
          messageKey: "notifications.joinRequestReceived",
          messageParams: { name, email },
          taskId: null,
          projectId: null,
          url: "/worklenz/admin-center/domains",
        });
      }

      const to = admins.rows.map(row => row.email as string).filter(Boolean);
      if (!to.length) return;
      await sendEmail({
        to,
        subject: "Someone asked to join your Worklenz workspace",
        html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#1f1f1f">
          <h2 style="margin:0 0 16px">New join request</h2>
          <p><b>${toEmailHtml(requesterName)}</b> (${escapeEmailHtml(requesterEmail)}) asked to join your workspace.</p>
          <p>Review the request in Admin center &rarr; Domains.</p>
          <p><a href="${getFrontendBaseUrl()}/worklenz/admin-center/domains">Open Admin center</a></p>
        </div>`,
      });
    } catch (error) {
      log_error(error);
    }
  }

  private static async notifyDeclined(email: string, organizationName: string) {
    try {
      await sendEmail({
        to: [email],
        subject: "Your request to join a Worklenz workspace was declined",
        html: `<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#1f1f1f">
          <h2 style="margin:0 0 16px">Request declined</h2>
          <p>An admin of <b>${toEmailHtml(organizationName)}</b> declined your request to join.</p>
          <p>You can still create your own workspace, or ask a colleague there to invite you.</p>
          <p><a href="${getFrontendBaseUrl()}/worklenz/setup">Open Worklenz</a></p>
        </div>`,
      });
    } catch (error) {
      log_error(error);
    }
  }

  // ---- admin side ----------------------------------------------------------------------------

  @HandleExceptions()
  public static async listRequests(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const status = typeof req.query.status === "string" ? req.query.status.toUpperCase() : "PENDING";
    const result = await db.query(
      `SELECT jr.id, jr.email, jr.status, jr.created_at, jr.decided_at, u.name,
                (u.email_verified_at IS NOT NULL) AS email_verified,
                target.id AS target_team_id, target.name AS target_team_name
         FROM organization_join_requests jr
                  JOIN organizations o ON o.id = jr.organization_id
                  JOIN users u ON u.id = jr.user_id
                  -- The team an approval would add them to. The admin confirms it by name.
                  LEFT JOIN teams target ON target.id = $3
         WHERE o.user_id = $1
           AND jr.status = $2
           AND u.is_deleted IS NOT TRUE
         ORDER BY jr.created_at DESC
         LIMIT 200;`,
      [req.user?.owner_id, status, req.user?.team_id],
    );
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  /**
   * Approving adds the person to the admin's current team through the normal member-invite flow, so
   * plan seat and trial limits apply exactly as they do for any other invitation. The person then
   * accepts the invitation like any invited user. The request names the team the admin confirmed; if
   * they have switched teams since, nothing happens.
   */
  @HandleExceptions()
  public static async approve(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // The row stays locked until the decision is written, so a second approve or a reject waits and
    // then finds the request no longer pending.
    const client = await db.pool.connect();
    let result: IDecision;
    try {
      await client.query("BEGIN");
      result = await this.approveLocked(req, client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    // Answer only once the decision is committed.
    return res.status(result.status).send(result.response);
  }

  private static async approveLocked(req: IWorkLenzRequest, client: PoolClient): Promise<IDecision> {
    const refused = (message: string, code?: string): IDecision => ({
      status: 200,
      response: new ServerResponse(false, code ? { code } : null, message),
    });

    if (!req.user?.team_id || req.body?.team_id !== req.user.team_id)
      return refused("Your current team has changed. Check the team and approve again.", "TEAM_CHANGED");

    const found = await client.query(
      `SELECT jr.id, jr.email, jr.user_id, jr.organization_id, u.email_verified_at, u.email AS current_email
       FROM organization_join_requests jr
                JOIN organizations o ON o.id = jr.organization_id
                JOIN users u ON u.id = jr.user_id
       WHERE jr.id = $1 AND o.user_id = $2 AND jr.status = 'PENDING' AND u.is_deleted IS NOT TRUE
       FOR UPDATE OF jr;`,
      [req.params.id, req.user?.owner_id],
    );
    const request = found.rows[0];
    if (!request) return { status: 404, response: new ServerResponse(false, null, "Request not found.") };

    // The domain may have been removed or the policy changed since the request was made.
    const stillEligible = await client.query(
      `SELECT 1
       FROM organization_domains d
       WHERE d.organization_id = $1
         AND d.domain = LOWER(SUBSTRING(TRIM($2) FROM '@([^@]+)$'))
         AND d.status = 'VERIFIED'
         AND d.join_policy <> 'OFF';`,
      [request.organization_id, request.email],
    );
    // The verification belongs to the account's current address, which must still be the one that asked.
    const sameAddress = normalizeEmail(request.current_email) === normalizeEmail(request.email);
    if (!request.email_verified_at || !sameAddress || !stillEligible.rowCount)
      return refused("This request is no longer valid for your domain settings.", "NO_LONGER_VALID");

    // They may already be in the team: invited by hand, or by an earlier approval whose status update
    // failed after the invitation was saved. Then only the request needs closing. An invitation can
    // exist without the account linked to it, so match its address too.
    const member = await client.query(
      `SELECT 1
       FROM team_members tm
       WHERE tm.team_id = $1
         AND tm.active IS TRUE
         AND (tm.user_id = $2
           OR (tm.user_id IS NULL AND EXISTS(SELECT 1
                                             FROM email_invitations ei
                                             WHERE ei.team_member_id = tm.id
                                               AND LOWER(TRIM(ei.email)) = $3)));`,
      [req.user?.team_id, request.user_id, normalizeEmail(request.email)],
    );
    if (!member.rowCount) {
      // Same pattern the member controller itself uses: it reads its input from req.body.
      req.body = { emails: [request.email], role_name: "Member" };
      const outcome = await runAndCapture(TeamMembersController.create.bind(TeamMembersController), req);
      if (!outcome.body?.done) {
        // Seat and trial limits come back as a code without a message.
        const code = (outcome.body?.body as { error_code?: string } | null | undefined)?.error_code;
        if (code === "SEAT_LIMIT_EXCEEDED")
          return refused("Your plan has no free seats. Add seats or upgrade, then approve again.", code);
        return refused(outcome.body?.message || "Could not add this person to the team.", code ?? "INVITE_REFUSED");
      }
    }

    await client.query(
      `UPDATE organization_join_requests
       SET status = 'APPROVED', decided_by = $2, decided_at = CURRENT_TIMESTAMP, team_id = $3
       WHERE id = $1;`,
      [request.id, req.user?.id, req.user?.team_id],
    );
    return { status: 200, response: new ServerResponse(true, null, "Request approved. An invitation was sent.") };
  }

  @HandleExceptions()
  public static async reject(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const result = await db.query(
      `UPDATE organization_join_requests jr
       SET status = 'REJECTED', decided_by = $3, decided_at = CURRENT_TIMESTAMP
       FROM organizations o
       WHERE jr.id = $1 AND o.id = jr.organization_id AND o.user_id = $2 AND jr.status = 'PENDING'
       RETURNING jr.id, jr.email, o.organization_name;`,
      [req.params.id, req.user?.owner_id, req.user?.id],
    );
    if (!result.rowCount) return res.status(404).send(new ServerResponse(false, null, "Request not found."));
    void this.notifyDeclined(result.rows[0].email, result.rows[0].organization_name);
    return res.status(200).send(new ServerResponse(true, null, "Request rejected."));
  }
}
