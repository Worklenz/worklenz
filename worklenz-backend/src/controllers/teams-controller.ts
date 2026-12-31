import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";

import db from "../config/db";
import { reevaluateDowngradeAfterInvitationAccepted } from "../services/plan-downgrade-service";
import { ServerResponse } from "../models/server-response";
import { isInviteFirstSignupEnabled } from "../shared/registration-context";
import WorklenzControllerBase from "./worklenz-controller-base";
import HandleExceptions from "../decorators/handle-exceptions";

export default class TeamsController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async create(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const { name } = req.body;

    const checkAvailabilityq = `SELECT * from teams WHERE user_id = $2 AND name = $1`;
    // The team is created under the active team's owner, which differs from the caller for members.
    const check = await db.query(checkAvailabilityq, [name, req.user?.owner_id ?? req.user?.id]);

    if (check.rows.length) return res.status(200).send(new ServerResponse(false, null, "Team name already exist. Try anothor!"));

    const q = `SELECT create_new_team($1, $2);`;
    const result = await db.query(q, [name, req.user?.id]);
    const [data] = result.rows;
    return res.status(200).send(new ServerResponse(true, data));
  }


  @HandleExceptions()
  public static async get(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT teams.id,
             teams.name,
             teams.created_at,
             organizations.logo_url,
             (teams.id = $2) AS active,
             (teams.user_id = $1) AS owner,
             COALESCE(
               (
                 SELECT roles.name
                 FROM team_members
                 JOIN roles ON roles.id = team_members.role_id
                 WHERE team_members.user_id = $1
                   AND team_members.team_id = teams.id
                   AND team_members.active IS TRUE
                 LIMIT 1
               ),
               CASE WHEN teams.user_id = $1 THEN 'Owner' END
             ) AS role_name,
             EXISTS(
               SELECT 1
               FROM email_invitations
               WHERE email_invitations.team_id = teams.id
                 AND email_invitations.team_member_id = (
                   SELECT id
                   FROM team_members
                   WHERE team_members.user_id = $1
                     AND team_members.team_id = teams.id
                 )
             ) AS pending_invitation,
             CASE
               WHEN teams.user_id = $1 THEN 'You'
               ELSE (
                 SELECT users.name
                 FROM users
                 WHERE users.id = teams.user_id
               )
             END AS owns_by
      FROM teams
      LEFT JOIN organizations
        ON organizations.id = teams.organization_id
      WHERE (teams.user_id = $1
         OR teams.id IN (
           SELECT team_members.team_id
           FROM team_members
           WHERE team_members.user_id = $1
             AND team_members.active IS TRUE
         ))
      -- Hide an unused personal team (a "shadow" workspace) once the user belongs to someone
      -- else's team: the only team they own, not active, no projects, nobody else in it, no
      -- pending invitations and no claimed domain. A team an owner adds next to their own is never hidden, however empty.
      -- Read-side only; nothing is deleted. Applies with invite-first signup only.
      AND NOT (
        $3::BOOLEAN
        AND teams.user_id = $1
        AND teams.id IS DISTINCT FROM $2
        AND NOT EXISTS (SELECT 1 FROM projects WHERE projects.team_id = teams.id)
        AND NOT EXISTS (
          SELECT 1 FROM team_members tm
          WHERE tm.team_id = teams.id AND tm.user_id IS DISTINCT FROM $1
        )
        AND NOT EXISTS (
          SELECT 1 FROM teams owned WHERE owned.user_id = $1 AND owned.id <> teams.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM organization_domains d WHERE d.organization_id = teams.organization_id
        )
        AND EXISTS (
          SELECT 1 FROM team_members other
          WHERE other.user_id = $1 AND other.team_id <> teams.id AND other.active IS TRUE
        )
      )
      ORDER BY teams.name;
    `;

    const result = await db.query(q, [req.user?.id, req.user?.team_id ?? null, isInviteFirstSignupEnabled()]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }


  @HandleExceptions()
  public static async getTeamInvites(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `
      SELECT id,
             team_id,
             team_member_id,
             (SELECT name FROM teams WHERE id = team_id) AS team_name,
             (SELECT name FROM users WHERE id = (SELECT user_id FROM teams WHERE id = team_id)) AS team_owner
      FROM email_invitations
      WHERE LOWER(email) = LOWER((SELECT email FROM users WHERE id = $1));
    `;

    const result = await db.query(q, [req.user?.id]);
    return res.status(200).send(new ServerResponse(true, result.rows));
  }

  @HandleExceptions()
  public static async update(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT accept_invitation($1, $2, $3) AS invitation;`;
    const result = await db.query(q, [
      req.user?.email,
      req.body.team_member_id,
      req.user?.id,
    ]);
    const [data] = result.rows;
    if (!data?.invitation) {
      return res.status(403).send(new ServerResponse(false, null, "Invalid or expired invitation"));
    }

    await reevaluateDowngradeAfterInvitationAccepted(data.invitation.id);

    if (req.body.show_alert) {
      return res.status(200).send(new ServerResponse(true, data.invitation, "Team invitation accepted"));
    }
    return res.status(200).send(new ServerResponse(true, data.invitation));
  }

  @HandleExceptions()
  public static async activate(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Update the active team and its suppression deadline under the same row
    // lock, so other replicas cannot auto-switch between the two writes.
    const activated = await db.query(
      `WITH switched AS (
         UPDATE users SET active_team = $1,
           manual_team_switch_until = clock_timestamp() + interval '15 seconds'
         WHERE id = $2 AND EXISTS (
           SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2 AND active = TRUE
         ) RETURNING id
       ), removed_invitations AS (
         DELETE FROM email_invitations WHERE team_id = $1 AND team_member_id IN (
           SELECT id FROM team_members WHERE team_id = $1 AND user_id = $2
         ) AND EXISTS (SELECT 1 FROM switched)
         RETURNING id
       ) SELECT id, (SELECT COUNT(*) FROM removed_invitations)::INT AS removed FROM switched`,
      [req.body.id, req.user?.id ?? null]
    );
    // No row means the caller has no active membership in that team (for example after being deactivated).
    if (!activated.rows.length) {
      return res.status(403).send(new ServerResponse(false, null, "Your access to this team has been deactivated."));
    }
    if (activated.rows[0].removed > 0) await reevaluateDowngradeAfterInvitationAccepted(req.body.id);

    // Refresh the user session with updated team data to ensure the new active_team
    // is immediately reflected in req.user. Without this, the session remains stale
    // until the next deserialize cycle, causing team switches to revert.
    if (req.user?.id) {
      try {
        const userQuery = `SELECT deserialize_user($1) AS user;`;
        const userResult = await db.query(userQuery, [req.user.id]);
        const refreshedUser = userResult.rows[0]?.user;
        if (refreshedUser) {
          req.user = refreshedUser;
        }
      } catch (error) {
        console.error('Failed to refresh user session after team activation:', error);
      }
    }

    return res.status(200).send(new ServerResponse(true, { subdomain: null }));
  }
}
