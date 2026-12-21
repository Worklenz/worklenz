import { createContext, useContext } from 'react';

/** `sprint` reuses backlog chrome for the active sprint, without create/lifecycle actions. */
export type TaskListMode = 'default' | 'backlog' | 'sprint';

export const TaskListModeContext = createContext<TaskListMode>('default');

export const useTaskListMode = (): TaskListMode => useContext(TaskListModeContext);

export const isSprintListChrome = (mode: TaskListMode): boolean =>
  mode === 'backlog' || mode === 'sprint';

/** Sentinel used by list API / quick-create for tasks with no sprint/phase. */
export const UNMAPPED_PHASE_ID = 'Unmapped';
