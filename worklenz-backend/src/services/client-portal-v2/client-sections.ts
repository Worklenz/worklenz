import { AuditActor, recordAuditEvent } from "./audit.service";
import { badRequest, notFound } from "./errors";
import { Queryable } from "./types";

/**
 * Which parts of the portal a client gets. The workspace has a default for each section and a client can differ
 * from it. This sits on top of the gating chain in scope.ts: a section that is off hides all of its items, one
 * that is on still shows only the items marked Client Visible.
 *
 * A file the team sent in a message or an approval stays open to the client with Files off, because somebody chose
 * to send it (see accessClientFile). Conversations about a task or file also stay.
 */
export const CLIENT_SECTIONS = ["progress", "tasks", "files", "invoices"] as const;
export type ClientSection = (typeof CLIENT_SECTIONS)[number];
export type ClientSections = Record<ClientSection, boolean>;
/** Null follows the workspace. */
export type ClientSectionOverrides = Record<ClientSection, boolean | null>;

/** Used for a workspace that never saved its portal settings. */
export const DEFAULT_CLIENT_SECTIONS: ClientSections = { progress: true, tasks: true, files: true, invoices: false };

const SECTION_LABELS: Record<ClientSection, string> = {
  progress: "Show progress and milestones",
  tasks: "Show tasks",
  files: "Show files",
  invoices: "Show invoices",
};

export interface ClientSectionSettings {
  /** What the client gets where it has no setting of its own. */
  workspace: ClientSections;
  overrides: ClientSectionOverrides;
}

export async function getClientSectionSettings(
  q: Queryable,
  teamId: string,
  clientId: string | null
): Promise<ClientSectionSettings> {
  const result = await q.query(
    `SELECT s.show_progress, s.show_tasks, s.show_files, s.visible_invoices AS show_invoices,
            o.show_progress AS own_progress, o.show_tasks AS own_tasks, o.show_files AS own_files,
            o.show_invoices AS own_invoices
       FROM (SELECT $1::uuid AS team_id) w
       LEFT JOIN client_portal_settings s ON s.organization_team_id = w.team_id
       LEFT JOIN client_portal_client_settings o ON o.team_id = w.team_id AND o.client_id = $2::uuid
      LIMIT 1`,
    [teamId, clientId]
  );
  const row = result.rows[0] ?? {};
  const workspace = {} as ClientSections;
  const overrides = {} as ClientSectionOverrides;
  for (const section of CLIENT_SECTIONS) {
    workspace[section] = row[`show_${section}`] ?? DEFAULT_CLIENT_SECTIONS[section];
    overrides[section] = row[`own_${section}`] ?? null;
  }
  return { workspace, overrides };
}

const effective = ({ workspace, overrides }: ClientSectionSettings): ClientSections => {
  const sections = {} as ClientSections;
  for (const section of CLIENT_SECTIONS) sections[section] = overrides[section] ?? workspace[section];
  return sections;
};

/** What this client gets: its own setting where it has one, otherwise the workspace's. */
export async function getClientSections(q: Queryable, teamId: string, clientId: string | null): Promise<ClientSections> {
  return effective(await getClientSectionSettings(q, teamId, clientId));
}

/** Refuses unknown sections and values, so a typo never looks saved. */
function parseOverrides(body: Record<string, unknown>): Partial<ClientSectionOverrides> {
  for (const [key, value] of Object.entries(body)) {
    if (!(CLIENT_SECTIONS as readonly string[]).includes(key)) throw badRequest(`Unknown section: ${key.slice(0, 50)}`);
    if (value !== null && typeof value !== "boolean") throw badRequest(`${key} must be true, false or null`);
  }
  return body as Partial<ClientSectionOverrides>;
}

/** The client's name, or a 404 when it is not a live client of this workspace. */
async function getClientName(q: Queryable, teamId: string, clientId: string, lock = false): Promise<string> {
  const result = await q.query(
    `SELECT COALESCE(NULLIF(TRIM(company_name), ''), name) AS name
       FROM clients WHERE id = $1 AND team_id = $2 AND deleted_at IS NULL${lock ? " FOR NO KEY UPDATE" : ""}`,
    [clientId, teamId]
  );
  if (!result.rows[0]) throw notFound("Client");
  return result.rows[0].name;
}

/** GET /organizations/:id/sections */
export async function readClientSections(q: Queryable, teamId: string, clientId: string): Promise<ClientSectionSettings> {
  await getClientName(q, teamId, clientId);
  return getClientSectionSettings(q, teamId, clientId);
}

/**
 * PUT /organizations/:id/sections. Takes only the sections to change; null goes back to the workspace's setting.
 * Every change is a permission change in the audit log. Run it in a transaction.
 */
export async function saveClientSections(
  tx: Queryable,
  input: { teamId: string; clientId: string; actor: AuditActor; body: Record<string, unknown> }
): Promise<ClientSectionSettings> {
  const { teamId, clientId } = input;
  const patch = parseOverrides(input.body);
  const clientName = await getClientName(tx, teamId, clientId, true);
  const { workspace, overrides: current } = await getClientSectionSettings(tx, teamId, clientId);
  const next: ClientSectionOverrides = { ...current, ...patch };

  await tx.query(
    `INSERT INTO client_portal_client_settings (team_id, client_id, show_progress, show_tasks, show_files, show_invoices)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (client_id) DO UPDATE SET
       show_progress = EXCLUDED.show_progress,
       show_tasks = EXCLUDED.show_tasks,
       show_files = EXCLUDED.show_files,
       show_invoices = EXCLUDED.show_invoices,
       updated_at = CURRENT_TIMESTAMP`,
    [teamId, clientId, next.progress, next.tasks, next.files, next.invoices]
  );

  for (const section of CLIENT_SECTIONS) {
    if (current[section] === next[section]) continue;
    const value = next[section] === null ? "Workspace default" : next[section] ? "On" : "Off";
    await recordAuditEvent(tx, {
      teamId,
      event: "Permission setting changed",
      actor: input.actor,
      clientId,
      clientName,
      targetType: "setting",
      targetLabel: `${SECTION_LABELS[section]}: ${value}`,
      metadata: { setting: SECTION_LABELS[section], from: current[section], to: next[section] },
    });
  }
  return { workspace, overrides: next };
}
