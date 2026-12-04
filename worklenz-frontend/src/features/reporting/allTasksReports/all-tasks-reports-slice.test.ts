import { describe, expect, it } from 'vitest';
import reducer, {
  fetchAllTasks,
  updateTaskPriority,
  updateTaskStatus,
} from './all-tasks-reports-slice';
import { IProjectTask } from '@/types/project/projectTasksViewModel.types';

const baseTask = {
  id: 'task-1',
  status_id: 'status-todo',
  status_name: 'To Do',
  status_color: '#a9a9a9',
  priority_id: 'priority-medium',
  priority_name: 'Medium',
  priority_color: '#DAA520',
} as IProjectTask;

const withTask = (task: IProjectTask) => {
  const initial = reducer(undefined, { type: 'unknown' });
  return {
    ...initial,
    tasksList: [task],
    groupedTasks: [
      { id: 'g1', name: 'Group', color: '#ccc', tasks: [task], isExpanded: true },
    ],
  };
};

describe('allTasksReportsSlice status/priority colors', () => {
  it('applies status updates with solid colors (strips socket alpha)', () => {
    const next = reducer(
      withTask({ ...baseTask }),
      updateTaskStatus({
        id: 'task-1',
        status_id: 'status-doing',
        status_name: 'Doing',
        color_code: '#70a6f369',
        color_code_dark: '#2684ff69',
      })
    );

    expect(next.tasksList[0].status_name).toBe('Doing');
    expect(next.tasksList[0].status_color).toBe('#70a6f3');
    expect(next.tasksList[0].status_color_dark).toBe('#2684ff');
    expect(next.groupedTasks[0].tasks[0].status_color).toBe('#70a6f3');
  });

  it('applies priority updates with solid colors (strips socket alpha)', () => {
    const next = reducer(
      withTask({ ...baseTask }),
      updateTaskPriority({
        id: 'task-1',
        priority_id: 'priority-critical',
        priority_name: 'Critical',
        color_code: '#8B1A1A69',
        color_code_dark: '#B2222269',
      })
    );

    expect(next.tasksList[0].priority_name).toBe('Critical');
    expect(next.tasksList[0].priority_color).toBe('#8B1A1A');
    expect(next.tasksList[0].priority_color_dark).toBe('#B22222');
    expect(next.groupedTasks[0].tasks[0].priority_color).toBe('#8B1A1A');
  });
});

describe('allTasksReportsSlice fetch request ordering', () => {
  it('ignores stale fulfilled and rejected fetches after a newer request completes', () => {
    const stats = {
      totalTasks: 1,
      completedTasks: 0,
      inProgressTasks: 0,
      overdueTasks: 0,
      unassignedTasks: 1,
      dueThisWeek: 0,
    };
    const createResponse = (taskName: string) => ({
      data: [{ ...baseTask, name: taskName }],
      total: 1,
      page: 1,
      pageSize: 50,
      stats,
    });

    let state = reducer(undefined, fetchAllTasks.pending('request-1', undefined));
    state = reducer(state, fetchAllTasks.pending('request-2', undefined));
    state = reducer(
      state,
      fetchAllTasks.fulfilled(createResponse('newer result'), 'request-2', undefined)
    );
    state = reducer(
      state,
      fetchAllTasks.fulfilled(createResponse('stale result'), 'request-1', undefined)
    );
    state = reducer(
      state,
      fetchAllTasks.rejected(new Error('stale request failed'), 'request-1', undefined)
    );

    expect(state.tasksList[0].name).toBe('newer result');
    expect(state.isLoading).toBe(false);
    expect(state.error).toBeNull();
  });
});
