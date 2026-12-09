import {IWorkLenzRequest} from "../../interfaces/worklenz-request";
import {IWorkLenzResponse} from "../../interfaces/worklenz-response";
import {ServerResponse} from "../../models/server-response";
import HandleExceptions from "../../decorators/handle-exceptions";
import db from "../../config/db";
import WorklenzControllerBase from "../worklenz-controller-base";
import {LOG_I18N_KEYS} from "../../shared/constants";
import { getFreePlanSettings, getOwnerIdByTeam } from "../../shared/paddle-utils";
import { isSelfHostedDeployment } from "../../shared/deployment-mode";
import { ActivityLoggingService } from "../../services/activity-logging.service";
import { actorFromSessionUser, logAuditEvent } from "../../services/audit-log.service";
import { AUDIT_EVENT_TYPE } from "../../shared/audit-log-constants";

/** Archiving projects, for the current member or for the whole team. */
export default class ProjectsArchiveController extends WorklenzControllerBase {
  @HandleExceptions()
  public static async toggleArchive(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    // Check current archive status and get project name
    const checkQ = `SELECT 
                      p.name, 
                      COALESCE(p.archived_for_team, FALSE) AS archived_for_team,
                      EXISTS(SELECT 1 FROM archived_projects WHERE user_id = $1 AND project_id = $2) AS is_archived
                    FROM projects p 
                    WHERE p.id = $2 AND p.team_id = $3`;
    const checkResult = await db.query(checkQ, [req.user?.id, req.params.id, req.user?.team_id]);
    
    if (checkResult.rows.length === 0) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const project = checkResult.rows[0];
    const wasArchived = project.is_archived;

    // A project archived for the team cannot be individually unarchived or toggled;
    // it must be restored for all members via toggleArchiveAll so quota is verified.
    if (project.archived_for_team) {
      return res.status(400).send(
        new ServerResponse(
          false,
          null,
          "This project is archived for the team and cannot be individually modified. Please restore it for all members."
        )
      );
    }
    
    const q = `SELECT toggle_archive_project($1, $2);`;
    const result = await db.query(q, [req.user?.id, req.params.id]);

    // Log the archive/unarchive action
    if (wasArchived) {
      await ActivityLoggingService.logProjectActivity({
        teamId: req.user?.team_id || "",
        projectId: req.params.id,
        userId: req.user?.id || "",
        i18nKey: LOG_I18N_KEYS.PROJECT_UNARCHIVED,
        projectName: project.name
      });
    } else {
      await ActivityLoggingService.logProjectArchived(
        req.user?.team_id || "",
        req.params.id,
        req.user?.id || "",
        project.name
      );
    }

    // toggle_archive_project() is a single flip, so "restored" is just
    // the wasArchived branch of the same toggle, not a separate endpoint.
    if (req.user?.organization_id) {
      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: wasArchived
          ? AUDIT_EVENT_TYPE.PROJECT_RESTORED.id
          : AUDIT_EVENT_TYPE.PROJECT_ARCHIVED.id,
        description: wasArchived
          ? `Restored project "${project.name}" from archive`
          : `Archived project "${project.name}"`,
      });
    }

    return res.status(200).send(new ServerResponse(true, result.rows || []));
  }

  @HandleExceptions()
  public static async toggleArchiveAll(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const checkResult = await db.query(
      `SELECT p.name,
              COALESCE(p.archived_for_team, FALSE) AS archived_for_team,
              EXISTS(SELECT 1 FROM archived_projects WHERE project_id = p.id) AS is_archived
       FROM projects p
       WHERE p.id = $1`,
      [req.params.id]
    );
    const project = checkResult.rows[0];

    if (!project) {
      return res.status(404).send(new ServerResponse(false, null, "Project not found"));
    }

    const isRestoring = Boolean(project.archived_for_team);

    if (isRestoring && !isSelfHostedDeployment() && req.user?.subscription_status === "free") {
      const ownerId = req.user?.owner_id || (req.user?.team_id ? await getOwnerIdByTeam(req.user.team_id) : null);
      if (ownerId) {
        const client = await db.pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`project-quota:${ownerId}`]);

          const limits = await getFreePlanSettings();
          const countRes = await client.query(
            `SELECT COUNT(*) FROM projects
             WHERE team_id IN (SELECT id FROM teams WHERE owner_id = $1)
               AND COALESCE(archived_for_team, FALSE) = FALSE`,
            [ownerId]
          );
          const projectsCount = countRes.rows[0]?.count || 0;
          const projectsLimit = parseInt(limits.projects_limit);

          if (parseInt(projectsCount) >= projectsLimit) {
            await client.query("ROLLBACK");
            return res.status(200).send(
              new ServerResponse(
                false,
                [],
                `Sorry, the free plan cannot have more than ${projectsLimit} projects.`
              )
            );
          }

          const q = `SELECT toggle_archive_all_projects($1);`;
          const result = await client.query(q, [req.params.id]);
          await client.query("COMMIT");

          if (req.user?.organization_id) {
            logAuditEvent({
              organizationId: req.user.organization_id,
              teamId: req.user.team_id || null,
              actor: actorFromSessionUser(req.user),
              eventType: AUDIT_EVENT_TYPE.PROJECT_RESTORED.id,
              description: `Restored project "${project.name}" for all members`,
            });
          }

          return res.status(200).send(new ServerResponse(true, result.rows[0]?.toggle_archive_all_projects || []));
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      }
    }

    const q = `SELECT toggle_archive_all_projects($1);`;
    const result = await db.query(q, [req.params.id]);
    const [data] = result.rows;

    if (req.user?.organization_id) {
      logAuditEvent({
        organizationId: req.user.organization_id,
        teamId: req.user.team_id || null,
        actor: actorFromSessionUser(req.user),
        eventType: isRestoring
          ? AUDIT_EVENT_TYPE.PROJECT_RESTORED.id
          : AUDIT_EVENT_TYPE.PROJECT_ARCHIVED.id,
        description: isRestoring
          ? `Restored project "${project.name}" for all members`
          : `Archived project "${project.name}" for all members`,
      });
    }

    return res.status(200).send(new ServerResponse(true, data?.toggle_archive_all_projects || []));
  }

}
