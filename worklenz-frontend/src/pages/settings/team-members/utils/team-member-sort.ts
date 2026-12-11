import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

export type SortOrder = 'asc' | 'desc';

export interface ISortPreference {
  field: string;
  order: SortOrder;
}

// Maps a role name to its sort level: Owner (1) → Admin (2) → Team Lead (3) → everyone
// else (4). Must stay in sync with the role_level CASE in
// worklenz-backend/src/controllers/team-members-controller.ts (get()) — unknown/custom
// roles fall back to level 4 there, so mirror that fallback here to keep the inline
// re-sort (sortTeamMembersByRole) consistent with a fresh server fetch.
const ROLE_LEVELS: Record<string, number> = {
  Owner: 1,
  Admin: 2,
  'Team Lead': 3,
  Member: 4,
};

// Prefer the server-computed role_level (handles custom admin roles); fall back to
// deriving it from the role name for optimistic rows that predate a refetch.
const resolveRoleLevel = (member: ITeamMemberViewModel): number =>
  typeof member.role_level === 'number'
    ? member.role_level
    : (ROLE_LEVELS[member.role_name ?? ''] ?? 4);

const compareText = (a?: string, b?: string): number =>
  (a || '').toLowerCase().localeCompare((b || '').toLowerCase());

// Re-sorts members by role level, keeping names alphabetical within each group
// regardless of direction — mirrors the backend ORDER BY.
export const sortTeamMembersByRole = (
  data: ITeamMemberViewModel[],
  order: SortOrder
): ITeamMemberViewModel[] => {
  const dir = order === 'desc' ? -1 : 1;
  return [...data].sort(
    (a, b) => (resolveRoleLevel(a) - resolveRoleLevel(b)) * dir || compareText(a.name, b.name)
  );
};

// Generic inline re-sort used after optimistic row edits. Mirrors the server-side
// ORDER BY for each sortable column (see fieldMapping in the backend get()) so a
// changed value lands on the right spot until the reconciling refetch lands.
export const sortMembersByField = (
  data: ITeamMemberViewModel[],
  field: string,
  order: SortOrder
): ITeamMemberViewModel[] => {
  if (field === 'role_level') {
    return sortTeamMembersByRole(data, order);
  }

  const dir = order === 'desc' ? -1 : 1;
  return [...data].sort((a, b) => {
    switch (field) {
      case 'projects_count':
        return (Number(a.projects_count || 0) - Number(b.projects_count || 0)) * dir;
      case 'department_name':
      case 'practice_name': {
        // Unassigned members stay last in both directions, as on the server.
        if (!a[field] || !b[field]) {
          return Number(!a[field]) - Number(!b[field]) || compareText(a.name, b.name);
        }
        return compareText(a[field], b[field]) * dir || compareText(a.name, b.name);
      }
      default:
        return compareText(a.name, b.name) * dir;
    }
  });
};

export const SORT_STORAGE_KEY = 'teamMembersSortPreference';

// Only these fields can be sorted via the column headers. Anything else in the
// persisted preference (e.g. a stale value from a previously sortable column) is
// rejected so the table never loads into an unsortable/invisible sort state.
const SORTABLE_FIELDS = [
  'role_level',
  'name',
  'department_name',
  'practice_name',
  'projects_count',
];

export const readSortPreference = (): ISortPreference | null => {
  try {
    const raw = localStorage.getItem(SORT_STORAGE_KEY);
    if (!raw) return null;
    const { field, order } = JSON.parse(raw) as { field?: unknown; order?: unknown };
    if (
      typeof field === 'string' &&
      (order === 'asc' || order === 'desc') &&
      SORTABLE_FIELDS.includes(field)
    ) {
      return { field, order };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
};

export const writeSortPreference = (preference: ISortPreference): void => {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(preference));
  } catch {
    // Ignore storage write errors
  }
};
