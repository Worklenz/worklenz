import type {
  ClientActivityKind,
  ClientBoardFilter,
  ClientBoardRow,
  ClientBoardSort,
} from '@/types/client-portal/v2/board';
import { portalPaths } from '../../portal-paths';

export const MANAGE_CLIENTS_PATH = `${portalPaths.clients}/manage`;

export const clientHubPath = (clientId: string) => `${portalPaths.clients}/${clientId}`;

/** Translation key and English text, so labels are translated where they are rendered. */
export interface Copy {
  key: string;
  defaultValue: string;
}

export const FILTERS: ({ value: ClientBoardFilter } & Copy)[] = [
  { value: 'active', key: 'filter.active', defaultValue: 'Active' },
  { value: 'attention', key: 'filter.attention', defaultValue: 'Needs attention' },
  { value: 'all', key: 'filter.all', defaultValue: 'All' },
];

export const SORTS: { value: ClientBoardSort; label: Copy; description: Copy }[] = [
  {
    value: 'recent_activity',
    label: { key: 'sort.recentActivity', defaultValue: 'Recent activity' },
    description: {
      key: 'sort.recentActivityHint',
      defaultValue: 'Latest task, comment, file, message, quote or invoice',
    },
  },
  {
    value: 'waiting_on_you',
    label: { key: 'sort.waiting', defaultValue: 'Waiting on you' },
    description: { key: 'sort.waitingHint', defaultValue: 'Most items needing your reply first' },
  },
  {
    value: 'outstanding',
    label: { key: 'sort.outstanding', defaultValue: 'Outstanding amount' },
    description: { key: 'sort.outstandingHint', defaultValue: 'Highest unpaid total first' },
  },
  {
    value: 'overdue',
    label: { key: 'sort.overdue', defaultValue: 'Overdue invoices' },
    description: { key: 'sort.overdueHint', defaultValue: 'Longest overdue first' },
  },
  {
    value: 'hours',
    label: { key: 'sort.hours', defaultValue: 'Hours this month' },
    description: { key: 'sort.hoursHint', defaultValue: 'Most hours logged first' },
  },
  {
    value: 'next_date',
    label: { key: 'sort.nextDate', defaultValue: 'Next date coming up' },
    description: {
      key: 'sort.nextDateHint',
      defaultValue: 'Soonest milestone, due date or project end',
    },
  },
  {
    value: 'client_since',
    label: { key: 'sort.clientSince', defaultValue: 'Client since' },
    description: { key: 'sort.clientSinceHint', defaultValue: 'Newest clients first' },
  },
  {
    value: 'name',
    label: { key: 'sort.name', defaultValue: 'Name' },
    description: { key: 'sort.nameHint', defaultValue: 'A to Z' },
  },
];

export interface BoardPreferences {
  filter: ClientBoardFilter;
  sort: ClientBoardSort;
  reverse: boolean;
}

export const BOARD_PREFERENCES_KEY = 'worklenz.clients.board.preferences';

export const DEFAULT_PREFERENCES: BoardPreferences = {
  filter: 'active',
  sort: 'recent_activity',
  reverse: false,
};

/** The remembered filter and sort. Storage can be blocked or hold an old value, so every field is checked. */
export const readBoardPreferences = (): BoardPreferences => {
  try {
    const stored = JSON.parse(
      localStorage.getItem(BOARD_PREFERENCES_KEY) ?? '{}'
    ) as Partial<BoardPreferences> | null;
    return {
      filter:
        FILTERS.find(option => option.value === stored?.filter)?.value ??
        DEFAULT_PREFERENCES.filter,
      sort: SORTS.find(option => option.value === stored?.sort)?.value ?? DEFAULT_PREFERENCES.sort,
      reverse: stored?.reverse === true,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
};

export const saveBoardPreferences = (preferences: BoardPreferences): void => {
  try {
    localStorage.setItem(BOARD_PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // Not being able to remember the choice must not break the list.
  }
};

export const PORTAL_STATUS_COPY: Record<ClientBoardRow['portal_status'], Copy> = {
  none: { key: 'portal.none', defaultValue: 'Portal: not invited' },
  invited: { key: 'portal.invited', defaultValue: 'Portal: invited' },
  active: { key: 'portal.active', defaultValue: 'Portal: active' },
  inactive: { key: 'portal.inactive', defaultValue: 'Client deactivated' },
};

export const ACTIVITY_COPY: Record<ClientActivityKind, Copy> = {
  task: { key: 'activity.task', defaultValue: 'Task' },
  comment: { key: 'activity.comment', defaultValue: 'Comment' },
  file: { key: 'activity.file', defaultValue: 'File' },
  time_log: { key: 'activity.timeLog', defaultValue: 'Time logged' },
  message: { key: 'activity.message', defaultValue: 'Message' },
  quote: { key: 'activity.quote', defaultValue: 'Quote' },
  invoice: { key: 'activity.invoice', defaultValue: 'Invoice' },
  approval: { key: 'activity.approval', defaultValue: 'Approval' },
  change_request: { key: 'activity.changeRequest', defaultValue: 'Change request' },
};

export const NEXT_DATE_COPY: Record<NonNullable<ClientBoardRow['next_date']>['kind'], Copy> = {
  milestone: { key: 'next.milestone', defaultValue: 'Milestone' },
  invoice_due: { key: 'next.invoiceDue', defaultValue: 'Invoice due' },
  approval_due: { key: 'next.approvalDue', defaultValue: 'Approval due' },
  project_end: { key: 'next.projectEnd', defaultValue: 'Project ends' },
};

/**
 * A YYYY-MM-DD value is a calendar day, but `new Date()` reads it as UTC midnight, which shows the
 * day before west of Greenwich. Adding a time makes it local.
 */
export const asLocalDay = (value: string): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value;

/** "Ana Maria Perera" -> first name "Ana", last name "Maria Perera". */
export const splitContactName = (name: string): { first_name: string; last_name?: string } => {
  const [first = '', ...rest] = name.trim().split(/\s+/);
  return { first_name: first, last_name: rest.join(' ') || undefined };
};
