// Sync with the client
export enum SocketEvents {
  LOGIN,
  LOGOUT,
  INVITATIONS_UPDATE,
  NOTIFICATIONS_UPDATE,
  TEAM_MEMBER_REMOVED,
  TASK_COMMENTS_UPDATED,
  QUICK_TASK,
  QUICK_ASSIGNEES_UPDATE,
  TASK_STATUS_CHANGE,
  TASK_PRIORITY_CHANGE,
  TASK_NAME_CHANGE,
  TASK_LABELS_CHANGE,
  CREATE_LABEL,
  TASK_END_DATE_CHANGE,
  TASK_START_DATE_CHANGE,
  TASK_TIME_ESTIMATION_CHANGE,
  TASK_DESCRIPTION_CHANGE,
  GET_TASK_PROGRESS,
  TASK_TIMER_START,
  TASK_TIMER_STOP,
  TASK_SORT_ORDER_CHANGE,
  JOIN_OR_LEAVE_PROJECT_ROOM,
  PROJECT_UPDATES_AVAILABLE,
  TASK_SUBSCRIBERS_CHANGE,
  PROJECT_SUBSCRIBERS_CHANGE,
  TASK_PHASE_CHANGE,
  ROADMAP_SORT_ORDER_CHANGE,
  PHASE_START_DATE_CHANGE,
  PHASE_END_DATE_CHANGE,
  NEW_PROJECT_COMMENT_RECEIVED,
  PROJECT_COMMENT_REACTION_ADDED,
  PROJECT_COMMENT_REACTION_REMOVED,
  PROJECT_COMMENT_EDITED,
  PROJECT_HEALTH_CHANGE,
  PROJECT_START_DATE_CHANGE,
  PROJECT_END_DATE_CHANGE,
  PROJECT_STATUS_CHANGE,
  PROJECT_CATEGORY_CHANGE,
  CREATE_PROJECT_CATEGORY,
  PT_QUICK_TASK,
  PT_NAME_CHANGE,
  PT_TASK_SORT_ORDER_CHANGE,
  PT_TASK_NAME_CHANGE,
  PT_TASK_TIME_ESTIMATION_CHANGE,
  PT_TASK_DESCRIPTION_CHANGE,
  PT_TASK_LABELS_CHANGE,
  PT_CREATE_LABEL,
  PT_TASK_PHASE_CHANGE,
  PT_TASK_STATUS_CHANGE,
  PT_TASK_PRIORITY_CHANGE,
  GANNT_DRAG_CHANGE,
  SCHEDULE_MEMBER_ALLOCATION_CREATE,
  SCHEDULE_MEMBER_START_DATE_CHANGE,
  SCHEDULE_MEMBER_END_DATE_CHANGE,
  PROJECT_DATA_CHANGE,
  /** Phase 6 — PM/finance/membership access changed; clients must re-check permissions. */
  PROJECT_PERMISSION_CHANGED,
  TASK_BILLABLE_CHANGE,
  TASK_RECURRING_CHANGE,
  TASK_ASSIGNEES_CHANGE,
  TASK_CUSTOM_COLUMN_UPDATE,
  CUSTOM_COLUMN_PINNED_CHANGE,
  CUSTOM_COLUMN_CREATED,
  TEAM_MEMBER_ROLE_CHANGE,

  // Task progress events
  UPDATE_TASK_PROGRESS,
  UPDATE_TASK_WEIGHT,
  TASK_PROGRESS_UPDATED,

  // Task subtasks count events
  GET_TASK_SUBTASKS_COUNT,
  TASK_SUBTASKS_COUNT,

  // Task completion events
  GET_DONE_STATUSES,

  // Task time log events
  TASK_TIME_LOG_UPDATED,

  // Schedule Timeline events
  SCHEDULE_TASK_UPDATE,
  SCHEDULE_TIME_OFF_ADDED,
  SCHEDULE_TIME_OFF_REMOVED,

  // Client Portal events
  CLIENT_PORTAL_NEW_MESSAGE,
  CLIENT_PORTAL_REQUEST_STATUS_UPDATED,
  CLIENT_PORTAL_PROJECT_UPDATED,
  CLIENT_PORTAL_INVOICE_CREATED,
  CLIENT_PORTAL_NOTIFICATION,

  // Chat events
  CHAT_SEND_MESSAGE,
  CHAT_JOIN,
  CHAT_LEAVE,
  CHAT_TYPING,
  CHAT_MESSAGE_READ,
  CHAT_MESSAGE_RECEIVED,

  // Due time event
  TASK_DUE_TIME_CHANGE,

  // Project chat / inbox events (append-only — numeric enum, positions must match frontend/backend)
  PROJECT_COMMENT_DELETED,
  PROJECT_COMMENT_PIN_CHANGED,

  // Subtask reordering
  SUBTASK_SORT_ORDER_CHANGE,

  // Personal task events
  PERSONAL_TASK_CREATED,
  PERSONAL_TASK_UPDATED,

  // Task attachments changed (created/deleted) so open task lists can refresh
  // without a manual reload. Appended last to keep existing numeric values.
  TASK_ATTACHMENTS_UPDATED,

  // Owner/admin reporting overview room (org-scoped). Appended last to keep numeric values.
  JOIN_OR_LEAVE_REPORTING_ROOM,

  // GitHub activity linked to one or more tasks changed (appended last to keep numeric values).
  GITHUB_TASK_ACTIVITY,

  // Sprint lifecycle changed; project clients should refresh their phase cache.
  PROJECT_SPRINTS_UPDATED,

  // Status-category group ordering changed; project members should refresh group order.
  PROJECT_STATUS_CATEGORY_ORDER_CHANGED,

  // Session was revoked by a password change; force the client to sign out.
  SESSION_REVOKED,

  // Project / team document room & realtime update events (append-only).
  JOIN_OR_LEAVE_DOCUMENT_ROOM,

  // A project document was updated or deleted; clients in the document room refetch.
  DOCUMENT_UPDATED,

  // Project files changed (uploaded/deleted); clients on the Files tab should refresh.
  // Appended last to keep existing numeric values.
  PROJECT_FILES_UPDATED,

  // Project links changed (created/updated/deleted); clients on the Links tab should refresh.
  // Appended last to keep existing numeric values.
  PROJECT_LINKS_UPDATED,

  // Appended last to keep existing numeric values.
  // A Roadmap layout or Roadmap tab was saved, undone, renamed or deleted; open Roadmaps refetch.
  ROADMAP_LAYOUT_CHANGED,

  // A project phase was created, renamed, recoloured, reordered or deleted; open Roadmaps refetch.
  // Payload is ids and an action only (see shared/project-phase-events.ts).
  PROJECT_PHASES_UPDATED,

  // Time off approval flow (append-only): a request was made / its state or tasks changed.
  TIME_OFF_REQUESTED,
  TIME_OFF_DECIDED,
  // Payload-free invalidation for non-approver Planner viewers when approved leave changes shared capacity.
  PLANNER_CAPACITY_UPDATED,
}
