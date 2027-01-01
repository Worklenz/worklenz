import { AuditActor, recordAuditEvent } from "./audit.service";
import { badRequest } from "./errors";
import { projectOpenForPortalSql } from "./scope";
import { Queryable } from "./types";

/**
 * The Portal Settings sections that v2 rebuilds. Company Details and Branding are unchanged and stay
 * with the v1 settings controller. There is no sign-in configuration: clients always sign in with a
 * one-time code sent to an email address the team (or a Client Admin) has added.
 */
export type ClientNotificationEvent =
  | "approval_request"
  | "comment_or_reply"
  | "file_shared"
  | "milestone_change"
  | "project_update"
  | "change_request_update"
  | "access_changes";

export type TeamNotificationEvent =
  | "client_comment"
  | "approval_decision"
  | "change_request"
  | "client_file_upload"
  | "payment_submitted";

export const CLIENT_NOTIFICATION_EVENTS: readonly ClientNotificationEvent[] = [
  "approval_request",
  "comment_or_reply",
  "file_shared",
  "milestone_change",
  "project_update",
  "change_request_update",
  "access_changes",
];

export const TEAM_NOTIFICATION_EVENTS: readonly TeamNotificationEvent[] = [
  "client_comment",
  "approval_decision",
  "change_request",
  "client_file_upload",
  "payment_submitted",
];

/** Messages staff send by hand (WhatsApp or a copied link). Null means the admin app's localized default. */
export const MESSAGE_TEMPLATE_KEYS = ["invite", "approval", "general"] as const;
export type MessageTemplateKey = (typeof MESSAGE_TEMPLATE_KEYS)[number];
export type MessageTemplates = Record<MessageTemplateKey, string | null>;
export const MESSAGE_TEMPLATE_MAX_LENGTH = 1000;

export interface PortalSettingsV2 {
  /** What clients see of a shared project, unless a client has its own setting (client-sections.ts). */
  show_progress: boolean;
  show_tasks: boolean;
  show_files: boolean;
  show_invoices: boolean;
  allow_client_uploads_default: boolean;
  admins_can_invite_users: boolean;
  admins_can_remove_users: boolean;
  client_email_events: Record<ClientNotificationEvent, boolean>;
  team_email_events: Record<TeamNotificationEvent, boolean>;
  /** Which events offer "Send on WhatsApp". Nothing is ever sent automatically. */
  client_whatsapp_events: Record<ClientNotificationEvent, boolean>;
  message_templates: MessageTemplates;
}

/** Spec defaults, used for a team that has never saved settings. */
export const DEFAULT_PORTAL_SETTINGS_V2: PortalSettingsV2 = {
  show_progress: true,
  show_tasks: true,
  show_files: true,
  show_invoices: false,
  allow_client_uploads_default: true,
  admins_can_invite_users: false,
  admins_can_remove_users: false,
  client_email_events: {
    approval_request: false,
    comment_or_reply: false,
    file_shared: false,
    milestone_change: false,
    project_update: false,
    change_request_update: false,
    access_changes: false,
  },
  team_email_events: {
    client_comment: false,
    approval_decision: false,
    change_request: false,
    client_file_upload: false,
    payment_submitted: false,
  },
  client_whatsapp_events: {
    approval_request: true,
    comment_or_reply: false,
    file_shared: false,
    milestone_change: false,
    project_update: false,
    change_request_update: false,
    access_changes: true,
  },
  message_templates: { invite: null, approval: null, general: null },
};

export type PortalSettingsV2Patch = {
  show_progress?: boolean;
  show_tasks?: boolean;
  show_files?: boolean;
  show_invoices?: boolean;
  allow_client_uploads_default?: boolean;
  admins_can_invite_users?: boolean;
  admins_can_remove_users?: boolean;
  client_email_events?: Partial<Record<ClientNotificationEvent, boolean>>;
  team_email_events?: Partial<Record<TeamNotificationEvent, boolean>>;
  client_whatsapp_events?: Partial<Record<ClientNotificationEvent, boolean>>;
  message_templates?: Partial<Record<MessageTemplateKey, string | null>>;
};

/** Refuses keys and values the settings do not have, so a typo is reported instead of silently dropped. */
export function assertValidSettingsPatch(patch: PortalSettingsV2Patch): void {
  const entriesOf = (field: string, value: unknown, keys: readonly string[]): Array<[string, unknown]> => {
    if (value === undefined) return [];
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw badRequest(`${field} must be an object`);
    const entries = Object.entries(value);
    const unknown = entries.find(([key]) => !keys.includes(key));
    if (unknown) throw badRequest(`Unknown ${field} key: ${unknown[0].slice(0, 50)}`);
    return entries;
  };
  for (const [field, keys] of [
    ["client_email_events", CLIENT_NOTIFICATION_EVENTS],
    ["client_whatsapp_events", CLIENT_NOTIFICATION_EVENTS],
    ["team_email_events", TEAM_NOTIFICATION_EVENTS],
  ] as const) {
    for (const [key, value] of entriesOf(field, patch[field], keys)) {
      if (typeof value !== "boolean") throw badRequest(`${field}.${key} must be true or false`);
    }
  }
  for (const [key, value] of entriesOf("message_templates", patch.message_templates, MESSAGE_TEMPLATE_KEYS)) {
    if (value !== null && typeof value !== "string") throw badRequest(`message_templates.${key} must be text`);
    if (typeof value === "string" && value.trim().length > MESSAGE_TEMPLATE_MAX_LENGTH) {
      throw badRequest(`A message can be at most ${MESSAGE_TEMPLATE_MAX_LENGTH} characters`, "TEMPLATE_TOO_LONG");
    }
  }
}

/** The patch over the current templates. Blank text goes back to the default. */
function mergeTemplates(current: MessageTemplates, patch: unknown): MessageTemplates {
  const source = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const next = { ...current };
  for (const key of MESSAGE_TEMPLATE_KEYS) {
    const value = source[key];
    if (value === undefined) continue;
    next[key] = typeof value === "string" && value.trim() ? value.trim() : null;
  }
  return next;
}

const asBool = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

/** Keeps only known keys with boolean values, over the existing value. */
function mergeFlags<K extends string>(
  keys: readonly K[],
  current: Record<K, boolean>,
  patch: unknown
): Record<K, boolean> {
  const source = patch && typeof patch === "object" ? (patch as Record<string, unknown>) : {};
  const next = { ...current };
  for (const key of keys) next[key] = asBool(source[key], current[key]);
  return next;
}

const rowToSettings = (row: any): PortalSettingsV2 => ({
  show_progress: row.show_progress !== false,
  show_tasks: row.show_tasks !== false,
  show_files: row.show_files !== false,
  show_invoices: row.visible_invoices === true,
  allow_client_uploads_default: row.allow_client_uploads_default !== false,
  admins_can_invite_users: row.poc_can_add_users === true,
  admins_can_remove_users: row.poc_can_remove_users === true,
  client_email_events: mergeFlags(
    CLIENT_NOTIFICATION_EVENTS,
    DEFAULT_PORTAL_SETTINGS_V2.client_email_events,
    row.client_email_events
  ),
  team_email_events: mergeFlags(
    TEAM_NOTIFICATION_EVENTS,
    DEFAULT_PORTAL_SETTINGS_V2.team_email_events,
    row.team_email_events
  ),
  client_whatsapp_events: mergeFlags(
    CLIENT_NOTIFICATION_EVENTS,
    DEFAULT_PORTAL_SETTINGS_V2.client_whatsapp_events,
    row.client_whatsapp_events
  ),
  message_templates: mergeTemplates(DEFAULT_PORTAL_SETTINGS_V2.message_templates, row.message_templates),
});

const SETTINGS_COLUMNS = `
  show_progress, show_tasks, show_files, visible_invoices, allow_client_uploads_default, poc_can_add_users, poc_can_remove_users,
  client_email_events, team_email_events, client_whatsapp_events, message_templates
`;

export async function getPortalSettingsV2(q: Queryable, teamId: string): Promise<PortalSettingsV2> {
  const result = await q.query(
    `SELECT ${SETTINGS_COLUMNS} FROM client_portal_settings WHERE organization_team_id = $1 LIMIT 1`,
    [teamId]
  );
  return result.rows[0] ? rowToSettings(result.rows[0]) : structuredCloneSettings(DEFAULT_PORTAL_SETTINGS_V2);
}

const structuredCloneSettings = (settings: PortalSettingsV2): PortalSettingsV2 =>
  JSON.parse(JSON.stringify(settings)) as PortalSettingsV2;

/** Applies a patch over the current settings and validates the result. Pure. */
export function applySettingsPatch(
  current: PortalSettingsV2,
  patch: PortalSettingsV2Patch
): PortalSettingsV2 {
  const next: PortalSettingsV2 = {
    show_progress: asBool(patch.show_progress, current.show_progress),
    show_tasks: asBool(patch.show_tasks, current.show_tasks),
    show_files: asBool(patch.show_files, current.show_files),
    show_invoices: asBool(patch.show_invoices, current.show_invoices),
    allow_client_uploads_default: asBool(
      patch.allow_client_uploads_default,
      current.allow_client_uploads_default
    ),
    admins_can_invite_users: asBool(patch.admins_can_invite_users, current.admins_can_invite_users),
    admins_can_remove_users: asBool(patch.admins_can_remove_users, current.admins_can_remove_users),
    client_email_events: mergeFlags(
      CLIENT_NOTIFICATION_EVENTS,
      current.client_email_events,
      patch.client_email_events
    ),
    team_email_events: mergeFlags(
      TEAM_NOTIFICATION_EVENTS,
      current.team_email_events,
      patch.team_email_events
    ),
    client_whatsapp_events: mergeFlags(
      CLIENT_NOTIFICATION_EVENTS,
      current.client_whatsapp_events,
      patch.client_whatsapp_events
    ),
    message_templates: mergeTemplates(current.message_templates, patch.message_templates),
  };

  return next;
}

/** The settings whose change is itself an auditable permission change. */
const PERMISSION_SETTINGS: Array<{
  label: string;
  read: (settings: PortalSettingsV2) => boolean;
}> = [
  { label: "Show progress and milestones in the client portal", read: s => s.show_progress },
  { label: "Show tasks in the client portal", read: s => s.show_tasks },
  { label: "Show files in the client portal", read: s => s.show_files },
  { label: "Show Invoices in the client portal", read: s => s.show_invoices },
  { label: "Let Client Admins invite users", read: s => s.admins_can_invite_users },
  { label: "Let Client Admins remove users", read: s => s.admins_can_remove_users },
];

/**
 * Saves a partial update and returns the full settings. Changing what clients see or either
 * Client Admin switch writes `Permission setting changed` with the setting and its new value.
 * Run it in a transaction so the audit events commit with the change.
 */
export async function savePortalSettingsV2(
  q: Queryable,
  input: { teamId: string; actor: AuditActor; patch: PortalSettingsV2Patch }
): Promise<PortalSettingsV2> {
  assertValidSettingsPatch(input.patch);
  const current = await getPortalSettingsV2(q, input.teamId);
  const next = applySettingsPatch(current, input.patch);

  await q.query(
    `INSERT INTO client_portal_settings (
       team_id, organization_team_id, visible_invoices, allow_client_uploads_default,
       poc_can_add_users, poc_can_remove_users, client_email_events, team_email_events,
       client_whatsapp_events, message_templates, show_progress, show_tasks, show_files
     ) VALUES ($1, $1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11, $12)
     ON CONFLICT (organization_team_id) DO UPDATE SET
       visible_invoices = EXCLUDED.visible_invoices,
       allow_client_uploads_default = EXCLUDED.allow_client_uploads_default,
       poc_can_add_users = EXCLUDED.poc_can_add_users,
       poc_can_remove_users = EXCLUDED.poc_can_remove_users,
       client_email_events = EXCLUDED.client_email_events,
       team_email_events = EXCLUDED.team_email_events,
       client_whatsapp_events = EXCLUDED.client_whatsapp_events,
       message_templates = EXCLUDED.message_templates,
       show_progress = EXCLUDED.show_progress,
       show_tasks = EXCLUDED.show_tasks,
       show_files = EXCLUDED.show_files,
       updated_at = CURRENT_TIMESTAMP`,
    [
      input.teamId,
      next.show_invoices,
      next.allow_client_uploads_default,
      next.admins_can_invite_users,
      next.admins_can_remove_users,
      JSON.stringify(next.client_email_events),
      JSON.stringify(next.team_email_events),
      JSON.stringify(next.client_whatsapp_events),
      JSON.stringify(next.message_templates),
      next.show_progress,
      next.show_tasks,
      next.show_files,
    ]
  );

  for (const setting of PERMISSION_SETTINGS) {
    const before = setting.read(current);
    const after = setting.read(next);
    if (before === after) continue;
    await recordAuditEvent(q, {
      teamId: input.teamId,
      event: "Permission setting changed",
      actor: input.actor,
      targetType: "setting",
      targetLabel: `${setting.label}: ${after ? "On" : "Off"}`,
      metadata: { setting: setting.label, from: before, to: after },
    });
  }

  return next;
}

export interface SharedCounts {
  tasks: { shared: number; total: number };
  files: { shared: number; total: number };
  milestones: { shared: number; total: number };
}

/**
 * "Currently shared across portal projects": how much of each kind is Client Visible, counted over
 * portal-enabled projects only. `clientIds` limits it to the projects of those clients; null for all.
 */
export async function getSharedCounts(
  q: Queryable,
  teamId: string,
  clientIds: string[] | null = null
): Promise<SharedCounts> {
  const result = await q.query(
    `WITH portal_projects AS (
       SELECT pcs.project_id
         FROM project_client_settings pcs
         JOIN projects p ON p.id = pcs.project_id
        WHERE pcs.team_id = $1 AND pcs.portal_enabled IS TRUE
          AND ${projectOpenForPortalSql("p")}
          AND ($2::uuid[] IS NULL OR p.client_id = ANY($2::uuid[]))
     )
     SELECT
       (SELECT COUNT(*)::int FROM tasks t
         WHERE t.archived IS FALSE AND t.project_id IN (SELECT project_id FROM portal_projects)) AS tasks_total,
       (SELECT COUNT(*)::int FROM client_portal_task_settings cts
          JOIN tasks t ON t.id = cts.task_id
         WHERE cts.visibility = 'client' AND t.archived IS FALSE
           AND cts.project_id IN (SELECT project_id FROM portal_projects)) AS tasks_shared,
       (SELECT COUNT(*)::int FROM project_files pf
         WHERE pf.status = 'active' AND pf.project_id IN (SELECT project_id FROM portal_projects)) AS files_total,
       (SELECT COUNT(*)::int FROM project_files pf
         WHERE pf.status = 'active' AND pf.portal_visibility = 'client'
           AND pf.project_id IN (SELECT project_id FROM portal_projects)) AS files_shared,
       (SELECT COUNT(*)::int FROM client_portal_milestones m
         WHERE m.project_id IN (SELECT project_id FROM portal_projects)) AS milestones_total,
       (SELECT COUNT(*)::int FROM client_portal_milestones m
         WHERE m.visibility = 'client'
           AND m.project_id IN (SELECT project_id FROM portal_projects)) AS milestones_shared`,
    [teamId, clientIds]
  );

  const row = result.rows[0] ?? {};
  return {
    tasks: { shared: row.tasks_shared ?? 0, total: row.tasks_total ?? 0 },
    files: { shared: row.files_shared ?? 0, total: row.files_total ?? 0 },
    milestones: { shared: row.milestones_shared ?? 0, total: row.milestones_total ?? 0 },
  };
}
