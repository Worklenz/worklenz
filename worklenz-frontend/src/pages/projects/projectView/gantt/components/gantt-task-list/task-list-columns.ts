// Column model and persisted preferences for the Roadmap task list.
//
// Preferences live in localStorage keyed by project — the same mechanism as the other Roadmap
// view preferences (grouping, phase sort, expanded rows, panel width), so they are per browser
// profile and project, not synced to the server.
import { useCallback, useMemo, useState } from 'react';

export type OptionalColumnKey = 'assignee' | 'startDate' | 'duration';
export type ColumnKey = 'name' | OptionalColumnKey;

export const COLUMN_MIN_WIDTH: Record<ColumnKey, number> = {
  name: 160,
  assignee: 90,
  startDate: 100,
  duration: 70,
};

export const COLUMN_DEFAULT_WIDTH: Record<OptionalColumnKey, number> = {
  assignee: 110,
  startDate: 110,
  duration: 80,
};

export const OPTIONAL_COLUMNS: OptionalColumnKey[] = ['assignee', 'startDate', 'duration'];

export interface TaskListColumnPrefs {
  visible: Record<OptionalColumnKey, boolean>;
  widths: Record<OptionalColumnKey, number>;
}

const STORAGE_PREFIX = 'gantt-task-list-columns';
export const getColumnsStorageKey = (projectId: string) => `${STORAGE_PREFIX}-${projectId}`;

const defaults = (): TaskListColumnPrefs => ({
  visible: { assignee: true, startDate: true, duration: true },
  widths: { ...COLUMN_DEFAULT_WIDTH },
});

const clampWidth = (key: OptionalColumnKey, value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.max(COLUMN_MIN_WIDTH[key], Math.round(value))
    : fallback;

export const readColumnPrefs = (projectId: string): TaskListColumnPrefs => {
  const result = defaults();
  try {
    const raw = localStorage.getItem(getColumnsStorageKey(projectId));
    if (!raw) return result;
    const parsed = JSON.parse(raw) as Partial<{
      visible: Partial<Record<OptionalColumnKey, unknown>>;
      widths: Partial<Record<OptionalColumnKey, unknown>>;
    }>;
    for (const key of OPTIONAL_COLUMNS) {
      if (typeof parsed.visible?.[key] === 'boolean') result.visible[key] = parsed.visible[key] as boolean;
      result.widths[key] = clampWidth(key, parsed.widths?.[key], result.widths[key]);
    }
  } catch {
    // Corrupt or unavailable storage: fall back to defaults.
  }
  return result;
};

export const useTaskListColumns = (projectId: string) => {
  const [prefs, setPrefs] = useState<TaskListColumnPrefs>(() => readColumnPrefs(projectId));
  const [loadedFor, setLoadedFor] = useState(projectId);

  // Switching projects re-reads that project's saved prefs.
  if (loadedFor !== projectId) {
    setLoadedFor(projectId);
    setPrefs(readColumnPrefs(projectId));
  }

  const persist = useCallback(
    (next: TaskListColumnPrefs) => {
      try {
        localStorage.setItem(getColumnsStorageKey(projectId), JSON.stringify(next));
      } catch {
        // Storage full/blocked: the change still applies for this session.
      }
    },
    [projectId]
  );

  const setVisible = useCallback(
    (key: OptionalColumnKey, visible: boolean) =>
      setPrefs(prev => {
        const next = { ...prev, visible: { ...prev.visible, [key]: visible } };
        persist(next);
        return next;
      }),
    [persist]
  );

  /** Live width while dragging (not persisted until commitWidth). */
  const setWidth = useCallback(
    (key: OptionalColumnKey, width: number) =>
      setPrefs(prev => ({
        ...prev,
        widths: { ...prev.widths, [key]: Math.max(COLUMN_MIN_WIDTH[key], Math.round(width)) },
      })),
    []
  );

  const commitWidths = useCallback(() => setPrefs(prev => (persist(prev), prev)), [persist]);

  const shownColumns = useMemo(
    () => OPTIONAL_COLUMNS.filter(key => prefs.visible[key]),
    [prefs.visible]
  );

  /** One grid template shared by the header and every row so columns always line up. */
  const gridTemplate = useMemo(
    () =>
      [
        `minmax(${COLUMN_MIN_WIDTH.name}px, 1fr)`,
        ...shownColumns.map(key => `${prefs.widths[key]}px`),
      ].join(' '),
    [shownColumns, prefs.widths]
  );

  return { prefs, shownColumns, gridTemplate, setVisible, setWidth, commitWidths };
};
