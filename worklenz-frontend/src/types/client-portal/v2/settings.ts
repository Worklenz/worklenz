/** Events that can email a client. In-app notifications are always on and cannot be switched off. */
export type ClientNotificationEvent =
  | 'approval_request'
  | 'comment_or_reply'
  | 'file_shared'
  | 'milestone_change'
  | 'project_update'
  | 'change_request_update'
  | 'access_changes';

export type TeamNotificationEvent =
  | 'client_comment'
  | 'approval_decision'
  | 'change_request'
  | 'client_file_upload'
  | 'payment_submitted';

export type MessageTemplateKey = 'invite' | 'approval' | 'general';

export interface MessageTemplates {
  invite: string | null;
  approval: string | null;
  general: string | null;
}

/**
 * Portal Settings v2. Company Details and Branding are unchanged and still use the existing
 * `IClientPortalSettings`; only the rebuilt sections are modelled here. There is no sign-in
 * configuration: clients always sign in with a one-time code emailed to an address that was added.
 */
export interface PortalSettingsV2 {
  /** Sharing & Visibility: which parts clients get, unless a client has its own setting. */
  show_progress: boolean;
  show_tasks: boolean;
  show_files: boolean;
  show_invoices: boolean;
  allow_client_uploads_default: boolean;
  /** Client Roles. */
  admins_can_invite_users: boolean;
  admins_can_remove_users: boolean;
  client_email_events: Record<ClientNotificationEvent, boolean>;
  client_whatsapp_events: Record<ClientNotificationEvent, boolean>;
  team_email_events: Record<TeamNotificationEvent, boolean>;
  message_templates: MessageTemplates;
}

/** The parts of the portal a client may get or not. */
export type ClientSection = 'progress' | 'tasks' | 'files' | 'invoices';

/** What one client sees: the workspace's setting, and its own where it has one (null follows the workspace). */
export interface ClientSectionSettings {
  workspace: Record<ClientSection, boolean>;
  overrides: Record<ClientSection, boolean | null>;
}

/** The parts of a project, as a client gets them. */
export type ProjectSections = Record<Exclude<ClientSection, 'invoices'>, boolean>;

/** "Currently shared across portal projects", counted over portal-enabled projects only. */
export interface SharedCounts {
  tasks: { shared: number; total: number };
  files: { shared: number; total: number };
  milestones: { shared: number; total: number };
}

export interface PortalSettingsV2Response {
  settings: PortalSettingsV2;
  shared: SharedCounts;
}
