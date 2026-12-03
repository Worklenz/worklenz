import { describe, expect, it } from 'vitest';
import dayjs from 'dayjs';
import reducer, {
  updateTaskDueDate,
  updateTaskEstimation,
  updateTaskPriority,
  updateTaskStatus,
  setCompletionStatus,
  fetchAllTasks,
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

describe('allTasksReportsSlice task date and estimation updates', () => {
  it('recalculates overdue fields when due dates change or are cleared', () => {
    const taskState = withTask({
      ...baseTask,
      report_date: dayjs().format('YYYY-MM-DD'),
      end_date: dayjs().subtract(1, 'day').format('YYYY-MM-DD'),
      is_completed: false,
      is_overdue: true,
      overdue_days: '1',
    });
    const initial = {
      ...taskState,
      stats: { ...taskState.stats, overdueTasks: 1 },
    };
    const updated = reducer(
      initial,
      updateTaskDueDate({
        id: 'task-1',
        end_date: dayjs().subtract(5, 'day').format('YYYY-MM-DD'),
      })
    );

    expect(updated.tasksList[0].is_overdue).toBe(true);
    expect(updated.tasksList[0].overdue_days).toBe('5');
    expect(updated.groupedTasks[0].tasks[0].overdue_days).toBe('5');

    const cleared = reducer(updated, updateTaskDueDate({ id: 'task-1', end_date: null }));
    expect(cleared.tasksList[0].end_date).toBeUndefined();
    expect(cleared.groupedTasks[0].tasks[0].end_date).toBeUndefined();
    expect(cleared.tasksList[0].is_overdue).toBe(false);
    expect(cleared.tasksList[0].overdue_days).toBeNull();
    expect(cleared.stats.overdueTasks).toBe(0);
  });

  it('uses the report date instead of the browser date for overdue days', () => {
    const initial = withTask({
      ...baseTask,
      report_date: dayjs().subtract(2, 'day').format('YYYY-MM-DD'),
      end_date: dayjs().subtract(5, 'day').format('YYYY-MM-DD'),
      is_completed: false,
      is_overdue: true,
      overdue_days: '3',
    });

    const next = reducer(
      initial,
      updateTaskStatus({
        id: 'task-1',
        statusCategory: { is_done: false },
      })
    );

    expect(next.tasksList[0].overdue_days).toBe('3');
  });

  it('updates overdue task stats once when a due date crosses the overdue boundary', () => {
    const initial = withTask({
      ...baseTask,
      report_date: dayjs().format('YYYY-MM-DD'),
      end_date: dayjs().add(1, 'day').format('YYYY-MM-DD'),
      is_completed: false,
      is_overdue: false,
      overdue_days: null,
    });

    const next = reducer(
      initial,
      updateTaskDueDate({
        id: 'task-1',
        end_date: dayjs().subtract(5, 'day').format('YYYY-MM-DD'),
      })
    );

    expect(next.tasksList[0].is_overdue).toBe(true);
    expect(next.groupedTasks[0].tasks[0].is_overdue).toBe(true);
    expect(next.stats.overdueTasks).toBe(1);
  });

  it('does not increment overdue stats for a completed-filtered report', () => {
    const initial = reducer(
      withTask({
        ...baseTask,
        report_date: dayjs().format('YYYY-MM-DD'),
        end_date: dayjs().subtract(2, 'day').format('YYYY-MM-DD'),
        is_completed: true,
        is_overdue: false,
        overdue_days: null,
      }),
      setCompletionStatus('completed')
    );

    const next = reducer(
      initial,
      updateTaskStatus({
        id: 'task-1',
        statusCategory: { is_done: false },
      })
    );

    expect(next.tasksList[0].is_completed).toBe(false);
    expect(next.tasksList[0].is_overdue).toBe(true);
    expect(next.stats.overdueTasks).toBe(0);
  });

  it('does not mark completed tasks as overdue', () => {
    const next = reducer(
      withTask({
        ...baseTask,
        is_completed: true,
        end_date: dayjs().subtract(5, 'day').format('YYYY-MM-DD'),
        is_overdue: true,
        overdue_days: '5',
      }),
      updateTaskDueDate({
        id: 'task-1',
        end_date: dayjs().subtract(3, 'day').format('YYYY-MM-DD'),
      })
    );

    expect(next.tasksList[0].is_overdue).toBe(false);
    expect(next.tasksList[0].overdue_days).toBeNull();
  });

  it('updates completion and overdue state when status changes before a due-date edit', () => {
    const initial = withTask({
      ...baseTask,
      end_date: dayjs().subtract(4, 'day').format('YYYY-MM-DD'),
      is_completed: false,
      is_overdue: true,
      overdue_days: '4',
    });

    const completed = reducer(
      initial,
      updateTaskStatus({
        id: 'task-1',
        statusCategory: { is_done: true },
      })
    );
    expect(completed.tasksList[0].is_completed).toBe(true);
    expect(completed.tasksList[0].is_overdue).toBe(false);
    expect(completed.tasksList[0].overdue_days).toBeNull();
    expect(completed.groupedTasks[0].tasks[0].is_overdue).toBe(false);

    const completedDueDateChanged = reducer(
      completed,
      updateTaskDueDate({
        id: 'task-1',
        end_date: dayjs().subtract(6, 'day').format('YYYY-MM-DD'),
      })
    );
    expect(completedDueDateChanged.tasksList[0].is_overdue).toBe(false);
    expect(completedDueDateChanged.tasksList[0].overdue_days).toBeNull();

    const reopened = reducer(
      completedDueDateChanged,
      updateTaskStatus({
        id: 'task-1',
        statusCategory: { is_done: false },
      })
    );
    expect(reopened.tasksList[0].is_completed).toBe(false);
    expect(reopened.tasksList[0].is_overdue).toBe(true);
    expect(reopened.tasksList[0].overdue_days).toBe('6');
    expect(reopened.groupedTasks[0].tasks[0].overdue_days).toBe('6');

    const reopenedDueDateChanged = reducer(
      reopened,
      updateTaskDueDate({
        id: 'task-1',
        end_date: dayjs().subtract(9, 'day').format('YYYY-MM-DD'),
      })
    );
    expect(reopenedDueDateChanged.tasksList[0].is_overdue).toBe(true);
    expect(reopenedDueDateChanged.tasksList[0].overdue_days).toBe('9');
    expect(reopenedDueDateChanged.groupedTasks[0].tasks[0].overdue_days).toBe('9');
  });

  it('formats updated estimates in the list and grouped tasks', () => {
    const next = reducer(
      withTask({ ...baseTask, total_time_string: '0h 0m' }),
      updateTaskEstimation({ id: 'task-1', total_minutes: 150 })
    );

    expect(next.tasksList[0].total_time_string).toBe('2h 30m');
    expect(next.tasksList[0].total_hours).toBe(2);
    expect(next.tasksList[0].total_minutes).toBe(150);
    expect(next.groupedTasks[0].tasks[0].total_time_string).toBe('2h 30m');
  });

  it('recalculates overlogged time for estimate changes in both collections', () => {
    const initial = withTask({
      ...baseTask,
      time_spent_seconds: 7200,
      overlogged_time_string: '1h 0m',
    });

    const stillOverlogged = reducer(
      initial,
      updateTaskEstimation({ id: 'task-1', total_minutes: 90 })
    );
    expect(stillOverlogged.tasksList[0].overlogged_time_string).toBe('0h 30m');
    expect(stillOverlogged.groupedTasks[0].tasks[0].overlogged_time_string).toBe('0h 30m');

    const noLongerOverlogged = reducer(
      stillOverlogged,
      updateTaskEstimation({ id: 'task-1', total_minutes: 120 })
    );
    expect(noLongerOverlogged.tasksList[0].overlogged_time_string).toBeNull();
    expect(noLongerOverlogged.groupedTasks[0].tasks[0].overlogged_time_string).toBeNull();
  });

  it('skips stale refresh results after a socket estimate update', () => {
    const task = {
      ...baseTask,
      total_minutes: 60,
      total_time_string: '1h 0m',
      time_spent_seconds: 7200,
      overlogged_time_string: '1h 0m',
    };
    const state = withTask(task);
    state.total = 1;
    state.stats = { ...state.stats, totalTasks: 1, overdueTasks: 1 };

    const pending = reducer(state, fetchAllTasks.pending('refresh-1', undefined));
    const edited = reducer(
      pending,
      updateTaskEstimation({ id: 'task-1', total_minutes: 90 })
    );
    const staleTask = { ...task };
    const staleResponse = reducer(
      edited,
      fetchAllTasks.fulfilled(
        {
          data: [staleTask],
          total: 99,
          stats: { ...state.stats, totalTasks: 99, overdueTasks: 99 },
          groups: [{ id: 'g1', name: 'Group', color: '#ccc', tasks: [staleTask] }],
        },
        'refresh-1',
        undefined
      )
    );

    expect(staleResponse.tasksList[0].total_time_string).toBe('1h 30m');
    expect(staleResponse.tasksList[0].overlogged_time_string).toBe('0h 30m');
    expect(staleResponse.groupedTasks[0].tasks[0].total_time_string).toBe('1h 30m');
    expect(staleResponse.total).toBe(1);
    expect(staleResponse.stats.totalTasks).toBe(1);
    expect(staleResponse.stats.overdueTasks).toBe(1);
    expect(staleResponse.needsRefresh).toBe(true);
  });
});
