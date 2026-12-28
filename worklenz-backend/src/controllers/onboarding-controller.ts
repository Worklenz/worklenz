import db from "../config/db";
import { IPassportSession } from "../interfaces/passport-session";
import { NotificationsService } from "../services/notifications/notifications.service";
import { generateProjectKey } from "../utils/generate-project-key";
import HandleExceptions from "../decorators/handle-exceptions";
import { IWorkLenzRequest } from "../interfaces/worklenz-request";
import { IWorkLenzResponse } from "../interfaces/worklenz-response";
import { ServerResponse } from "../models/server-response";
import { LOG_DESCRIPTIONS } from "../shared/constants";
import { ensureWorkspace } from "../shared/ensure-workspace";
import { IO } from "../shared/io";
import ProjectTemplatesControllerBase from "./project-templates/project-templates-base";

interface ISetupAccountFromTemplateBody {
  template_id?: string;
  team_name?: string;
  project_name?: string | null;
}

const PROJECT_NAME_MAX_LENGTH = 100; // projects_name_check
const PROJECT_NAME_TOO_LONG_MESSAGE = `Project name must be ${PROJECT_NAME_MAX_LENGTH} characters or fewer.`;
const isProjectNameTooLong = (name: unknown): boolean => [...String(name ?? "")].length > PROJECT_NAME_MAX_LENGTH;

const NOT_OWNER_MESSAGE = "Only the workspace owner can run account setup.";

export default class OnboardingController extends ProjectTemplatesControllerBase {
  /**
   * Setup renames the team and records an organization for the caller, so someone who only joined
   * another person's team must not run it.
   */
  private static async ownsTeam(userId: string, teamId: string): Promise<boolean> {
    const result = await db.query("SELECT 1 FROM teams WHERE id = $1 AND user_id = $2;", [teamId, userId]);
    return Boolean(result.rowCount);
  }

  @HandleExceptions()
  private static async updateTeamName(
    name: string,
    team_id: string,
    user_id: string,
  ) {
    const q = `UPDATE teams SET name = TRIM($1::TEXT) WHERE id = $2 AND user_id = $3;`;
    const result = await db.query(q, [name, team_id, user_id]);
    return result.rows;
  }

  @HandleExceptions()
  private static async handleAccountSetup(
    project_id: string,
    user_id: string,
    team_name: string,
  ) {
    // update user setup status
    await db.query(`UPDATE users SET setup_completed = TRUE WHERE id = $1;`, [
      user_id,
    ]);

    await db.query(
      `INSERT INTO organizations (user_id, organization_name, contact_number, contact_number_secondary, trial_in_progress,
                            trial_expire_date, subscription_status)
                        VALUES ($1, TRIM($2::TEXT), NULL, NULL, TRUE, CURRENT_DATE + INTERVAL '14 days', 'trialing')
                        ON CONFLICT (user_id) DO UPDATE SET organization_name = TRIM($2::TEXT);`,
      [user_id, team_name],
    );
  }

  /** The account setup wizard (POST /settings/setup): names the workspace and creates the first project. */
  @HandleExceptions()
  public static async setup(req: IWorkLenzRequest, res: IWorkLenzResponse): Promise<IWorkLenzResponse> {
    const q = `SELECT complete_account_setup($1, $2, $3) AS account;`;
    // Checked before the workspace is created, so a refusal leaves nothing behind.
    if (isProjectNameTooLong(req.body.project_name))
      return res.status(200).send(new ServerResponse(false, null, PROJECT_NAME_TOO_LONG_MESSAGE));

    req.body.key = generateProjectKey(req.body.project_name, []) || null;

    // Lazy signup: the workspace is created here, named from the wizard's organization step.
    const teamId = await ensureWorkspace(req, req.body.team_name);
    if (!teamId)
      return res.status(200).send(new ServerResponse(false, null, "Account setup failed! Please try again"));
    if (!(await this.ownsTeam(req.user?.id as string, teamId)))
      return res.status(200).send(new ServerResponse(false, null, NOT_OWNER_MESSAGE));

    const result = await db.query(q, [req.user?.id, teamId, JSON.stringify(req.body)]);
    const [data] = result.rows;

    if (!data)
      return res.status(200).send(new ServerResponse(false, null, "Account setup failed! Please try again"));

    const newMembers = data.account.members || [];

    // Pass project_id so invitation emails include direct project access link
    NotificationsService.sendTeamMembersInvitations(newMembers, req.user as IPassportSession, data.account.id);

    return res.status(200).send(new ServerResponse(true, data.account));
  }

  @HandleExceptions()
  private static async getDefaultProjectStatusId() {
    const q = `SELECT id FROM sys_project_statuses WHERE is_default IS TRUE LIMIT 1;`;
    const result = await db.query(q, []);
    return result.rows[0]?.id ?? null;
  }

  @HandleExceptions()
  private static async getDefaultProjectHealthId() {
    const q = `SELECT id FROM sys_project_healths WHERE is_default IS TRUE LIMIT 1;`;
    const result = await db.query(q, []);
    return result.rows[0]?.id ?? null;
  }

  @HandleExceptions()
  public static async setupAccountFromTemplate(
    req: IWorkLenzRequest,
    res: IWorkLenzResponse,
  ): Promise<IWorkLenzResponse> {
    const { template_id, team_name, project_name } =
      (req.body || {}) as ISetupAccountFromTemplateBody;

    if (isProjectNameTooLong(project_name))
      return res.status(200).send(new ServerResponse(false, null, PROJECT_NAME_TOO_LONG_MESSAGE));

    const userId = req.user?.id;
    // Lazy signup: create the workspace now if the user does not have one yet.
    const teamId = userId ? await ensureWorkspace(req, team_name) : null;

    if (!userId || !teamId) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Session is invalid. Please sign in again."));
    }

    if (!(await this.ownsTeam(userId, teamId))) {
      return res.status(200).send(new ServerResponse(false, null, NOT_OWNER_MESSAGE));
    }

    if (!template_id || typeof template_id !== "string") {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Template ID is required."));
    }

    const safeTeamName = (team_name || "").trim();
    if (!safeTeamName) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Team name is required."));
    }

    const templateData = await this.getTemplateData(template_id);
    if (!templateData) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Template not found."));
    }

    const tasks = Array.isArray(templateData.tasks) ? templateData.tasks : [];
    const phases = Array.isArray(templateData.phases) ? templateData.phases : [];
    const labels = Array.isArray(templateData.labels) ? templateData.labels : [];

    const defaultStatusId = await this.getDefaultProjectStatusId();
    const defaultHealthId = await this.getDefaultProjectHealthId();

    if (!defaultStatusId || !defaultHealthId) {
      return res
        .status(200)
        .send(new ServerResponse(false, null, "Project defaults are missing. Please contact support."));
    }

    const safeProjectName = typeof project_name === "string" ? project_name.trim() : "";

    const projectData: any = {
      name: safeProjectName || templateData.name,
      notes: templateData.description,
      phase_label: templateData.phase_label,
      color_code: templateData.color_code,
      image_url: templateData.image_url,
      team_id: teamId,
      user_id: userId,
      folder_id: null,
      category_id: null,
      status_id: defaultStatusId,
      project_created_log: LOG_DESCRIPTIONS.PROJECT_CREATED,
      project_member_added_log: LOG_DESCRIPTIONS.PROJECT_MEMBER_ADDED,
      health_id: defaultHealthId,
      working_days: 0,
      man_days: 0,
      hours_per_day: 8,
    };

    const projectId = await this.importTemplate(projectData);

    await this.updateTeamName(safeTeamName, teamId, userId);
    await this.insertTeamLabels(labels, teamId);
    await this.insertProjectPhases(phases, projectId as string);
    await this.insertProjectTasks(
      tasks,
      teamId,
      projectId as string,
      userId,
      IO.getSocketById(req.user?.socket_id as string),
    );

    await this.handleAccountSetup(projectId as string, userId, safeTeamName);

    this.logProjectCreatedFromTemplate(req.user, projectData.name);

    return res.status(200).send(new ServerResponse(true, { id: projectId }));
  }
}
