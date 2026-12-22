import { isGroupingType, type GroupingType } from '@/features/task-management/grouping.slice';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';

export type ProjectLoadResult =
  | { kind: 'ok'; project: IProjectViewModel }
  | { kind: 'redirect'; error?: 'forbidden' | 'failed'; serverMessage?: string };

interface RejectedPayload {
  statusCode?: unknown;
  message?: unknown;
}

interface DispatchedActionResult {
  type?: unknown;
  payload?: unknown;
}

export const classifyProjectLoadResult = (
  result: PromiseSettledResult<unknown>
): ProjectLoadResult => {
  if (result.status === 'rejected') {
    return { kind: 'redirect' };
  }

  if (!result.value || typeof result.value !== 'object') {
    return { kind: 'redirect' };
  }

  const action = result.value as DispatchedActionResult;

  // Check if the Redux action was rejected (type ends with '/rejected')
  if (typeof action.type === 'string' && action.type.includes('/rejected')) {
    const payload =
      action.payload && typeof action.payload === 'object'
        ? (action.payload as RejectedPayload)
        : undefined;

    if (payload?.statusCode === 403) {
      const serverMessage =
        typeof payload.message === 'string' && payload.message.length > 0
          ? payload.message
          : undefined;
      return serverMessage
        ? { kind: 'redirect', error: 'forbidden', serverMessage }
        : { kind: 'redirect', error: 'forbidden' };
    }

    return { kind: 'redirect', error: 'failed' };
  }

  if (!action.payload) {
    return { kind: 'redirect' };
  }

  return { kind: 'ok', project: action.payload as IProjectViewModel };
};

export const resolveGroupingType = (value: unknown): GroupingType =>
  isGroupingType(value) ? value : 'status';

export const resolveProjectGroupBy = (
  project: Pick<IProjectViewModel, 'task_list_group_by' | 'board_group_by'> | null | undefined
): { taskListGroupBy: GroupingType; boardGroupBy: GroupingType } => ({
  taskListGroupBy: resolveGroupingType(project?.task_list_group_by),
  boardGroupBy: resolveGroupingType(project?.board_group_by),
});
