/**
 * Task rows a person added to a week that have no saved time yet. They live in localStorage, keyed by
 * user and week, so a reload keeps them. A row is dropped once the API grid has time for its task.
 */
export interface LocalRow {
  taskId: string;
  taskName: string;
  projectId: string;
  projectName: string;
  projectColor: string | null;
}

const key = (userId: string, weekStart: string) => `worklenz.timesheets.rows.${userId}.${weekStart}`;

export function loadLocalRows(userId: string | undefined, weekStart: string): LocalRow[] {
  if (!userId) return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key(userId, weekStart)) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (row): row is LocalRow =>
        typeof row === 'object' && row !== null && typeof row.taskId === 'string' && typeof row.projectId === 'string'
    );
  } catch {
    return [];
  }
}

export function saveLocalRows(userId: string | undefined, weekStart: string, rows: LocalRow[]): void {
  if (!userId) return;
  try {
    if (rows.length === 0) localStorage.removeItem(key(userId, weekStart));
    else localStorage.setItem(key(userId, weekStart), JSON.stringify(rows));
  } catch {
    // Storage can be full or blocked. The rows then last only for this visit.
  }
}
