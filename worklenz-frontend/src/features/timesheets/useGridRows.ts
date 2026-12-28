import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ITimesheetGridRow } from '@/types/timesheets/timesheets.types';
import { loadLocalRows, saveLocalRows, type LocalRow } from './local-rows';

export interface GridTaskRow {
  taskId: string;
  taskName: string;
  projectId: string;
  projectName: string;
  projectColor: string | null;
  teamName: string | null;
  /** Only known for rows from the API. Rows added here show no billable tag until they have time. */
  billable: boolean | null;
  seconds: Record<string, number>;
  entries: Record<string, number>;
  totalSeconds: number;
  /** True for a row added in this browser that has no saved time yet. */
  isLocal: boolean;
}

export interface GridProjectGroup {
  projectId: string;
  projectName: string;
  projectColor: string | null;
  teamName: string | null;
  rows: GridTaskRow[];
}

/**
 * The rows of a week: tasks with time from the API, plus empty rows the person added. Added rows are
 * kept in localStorage per user and week, and dropped as soon as the API has time for their task.
 */
export function useGridRows(userId: string | undefined, weekStart: string, grid: ITimesheetGridRow[]) {
  const [localRows, setLocalRows] = useState<LocalRow[]>(() => loadLocalRows(userId, weekStart));

  // A different person or week has its own list.
  useEffect(() => {
    setLocalRows(loadLocalRows(userId, weekStart));
  }, [userId, weekStart]);

  // A row with saved time is no longer local.
  useEffect(() => {
    const saved = new Set(grid.map(row => row.taskId));
    setLocalRows(previous => {
      const remaining = previous.filter(row => !saved.has(row.taskId));
      if (remaining.length === previous.length) return previous;
      saveLocalRows(userId, weekStart, remaining);
      return remaining;
    });
  }, [grid, userId, weekStart]);

  const addRows = useCallback(
    (rows: LocalRow[]) => {
      setLocalRows(previous => {
        const known = new Set([...previous.map(row => row.taskId), ...grid.map(row => row.taskId)]);
        const added = rows.filter(row => !known.has(row.taskId));
        if (added.length === 0) return previous;
        const next = [...previous, ...added];
        saveLocalRows(userId, weekStart, next);
        return next;
      });
    },
    [grid, userId, weekStart]
  );

  const removeRow = useCallback(
    (taskId: string) => {
      setLocalRows(previous => {
        const next = previous.filter(row => row.taskId !== taskId);
        saveLocalRows(userId, weekStart, next);
        return next;
      });
    },
    [userId, weekStart]
  );

  const groups = useMemo(() => {
    const byProject = new Map<string, GridProjectGroup>();
    const group = (projectId: string, projectName: string, projectColor: string | null, teamName: string | null) => {
      let found = byProject.get(projectId);
      if (!found) {
        found = { projectId, projectName, projectColor, teamName, rows: [] };
        byProject.set(projectId, found);
      }
      return found;
    };
    for (const row of grid) {
      group(row.projectId, row.projectName, row.projectColor, row.teamName).rows.push({
        taskId: row.taskId,
        taskName: row.taskName,
        projectId: row.projectId,
        projectName: row.projectName,
        projectColor: row.projectColor,
        teamName: row.teamName,
        billable: row.billable,
        seconds: row.seconds,
        entries: row.entries,
        totalSeconds: row.totalSeconds,
        isLocal: false,
      });
    }
    for (const row of localRows) {
      const target = group(row.projectId, row.projectName, row.projectColor, null);
      target.rows.push({
        taskId: row.taskId,
        taskName: row.taskName,
        projectId: row.projectId,
        projectName: row.projectName,
        projectColor: row.projectColor,
        teamName: target.teamName,
        billable: null,
        seconds: {},
        entries: {},
        totalSeconds: 0,
        isLocal: true,
      });
    }
    return Array.from(byProject.values()).sort((a, b) => a.projectName.localeCompare(b.projectName));
  }, [grid, localRows]);

  return { groups, addRows, removeRow };
}
