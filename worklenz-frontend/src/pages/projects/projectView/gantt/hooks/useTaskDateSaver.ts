import { useCallback, useRef } from 'react';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { roadmapApi, useUpdateTaskDatesMutation } from '../services/roadmap-api.service';
import { GanttGroupingMode } from '../types/gantt-types';
import { formatDateLocal } from '../utils/date-utils';
import {
  beginDateWrite,
  completeDateWrite,
  DateValue,
  queueDateWrite,
} from '../utils/pending-task-dates';

const GROUP_BY_MODES: GanttGroupingMode[] = ['phase', 'status', 'priority'];

/**
 * Saves a task's (or subtask's) roadmap dates optimistically.
 *
 * The new dates are written into the RTK Query cache before the request is sent, so the
 * bar, phase bars and dependency lines all render the new position straight away. If the
 * save fails the dates roll back once and the promise rejects so the caller can show an
 * error. Saves for the same task are sent one after another, across Roadmap tabs too.
 * `onAllSaved` runs once when every outstanding save has succeeded.
 */
export const useTaskDateSaver = (projectId: string | undefined, onAllSaved?: () => void) => {
  const dispatch = useAppDispatch();
  const [updateTaskDates] = useUpdateTaskDatesMutation();
  const outstanding = useRef(0);
  const anySuccess = useRef(false);
  const onAllSavedRef = useRef(onAllSaved);
  onAllSavedRef.current = onAllSaved;

  // Writes the dates into every cached grouping variant; returns what the task held before.
  const writeCache = useCallback(
    (taskId: string, start: DateValue, end: DateValue) => {
      let previous = null as { start: DateValue; end: DateValue } | null;
      if (!projectId) return previous;
      GROUP_BY_MODES.forEach(groupBy => {
        dispatch(
          roadmapApi.util.updateQueryData('getRoadmapTasks', { projectId, groupBy }, draft => {
            const apply = (item: { start_date: string | null; end_date: string | null }) => {
              if (!previous) previous = { start: item.start_date, end: item.end_date };
              item.start_date = start;
              item.end_date = end;
            };
            draft.body.forEach(task => {
              if (task.id === taskId) apply(task);
              task.subtasks?.forEach(sub => {
                if (sub.id === taskId) apply(sub);
              });
            });
          })
        );
      });
      return previous as { start: DateValue; end: DateValue } | null;
    },
    [dispatch, projectId]
  );

  return useCallback(
    (taskId: string, startDate: Date | null, endDate: Date | null): Promise<void> => {
      const start = startDate ? formatDateLocal(startDate) : null;
      const end = endDate ? formatDateLocal(endDate) : null;

      const previous = writeCache(taskId, start, end) ?? { start: null, end: null };
      const version = beginDateWrite(taskId, start, end, previous);
      outstanding.current += 1;

      const run = async () => {
        let ok = false;
        try {
          const res = await updateTaskDates({
            task_id: taskId,
            start_date: start,
            end_date: end,
          }).unwrap();
          if (res?.done === false) {
            throw new Error(res.message || 'Failed to update task dates');
          }
          ok = true;
        } finally {
          const rollback = completeDateWrite(taskId, version, ok, start, end);
          if (rollback) writeCache(taskId, rollback.start, rollback.end);
          if (ok) anySuccess.current = true;
          outstanding.current -= 1;
          // One follow-up refetch for the whole burst of saves, and none if they all failed
          // (the rollback above already restored the cache).
          if (outstanding.current === 0) {
            const refetch = anySuccess.current;
            anySuccess.current = false;
            if (refetch) onAllSavedRef.current?.();
          }
        }
      };

      return queueDateWrite(taskId, run);
    },
    [updateTaskDates, writeCache]
  );
};
