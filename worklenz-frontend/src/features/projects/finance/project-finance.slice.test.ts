import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import reducer, {
  fetchProjectFinancesSilent,
  fetchSubTasks,
  setActiveGroup,
  setBillableFilter,
} from './project-finance.slice';
import { projectFinanceApiService } from '@/api/project-finance-ratecard/project-finance.api.service';
import type { IProjectFinanceResponse, IProjectFinanceTask } from '@/types/project/project-finance.types';

vi.mock('@/api/project-finance-ratecard/project-finance.api.service', () => ({
  projectFinanceApiService: {
    getProjectTasks: vi.fn(),
    getSubTasks: vi.fn(),
  },
}));

const createTask = (overrides: Partial<IProjectFinanceTask> = {}): IProjectFinanceTask => ({
  id: 'task-1',
  name: 'Parent Task',
  estimated_seconds: 3600,
  total_minutes: 60,
  estimated_hours: '1h',
  total_time_logged_seconds: 0,
  total_time_logged: '0h',
  estimated_cost: 100,
  actual_cost_from_logs: 0,
  members: [],
  billable: true,
  fixed_cost: 0,
  variance: -100,
  total_budget: 100,
  total_actual: 0,
  sub_tasks_count: 1,
  show_sub_tasks: false,
  ...overrides,
});

const createResponse = (
  tasks: IProjectFinanceTask[],
  projectId = 'project-1',
  groupId = 'status-open'
): IProjectFinanceResponse => ({
  groups: [
    {
      group_id: groupId,
      group_name: 'Open',
      color_code: '#1890ff',
      color_code_dark: '#1890ff',
      tasks,
    },
  ],
  project_rate_cards: [],
  project: {
    id: projectId,
    name: 'Test Project',
    currency: 'USD',
    calculation_method: 'hourly',
    hours_per_day: 8,
  },
});

describe('projectFinancesSlice silent refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not wipe loaded sub_tasks into [] on parent-only silent refresh', async () => {
    const child = createTask({
      id: 'sub-1',
      name: 'Child Task',
      sub_tasks_count: 0,
      estimated_cost: 100,
      total_budget: 100,
      variance: -100,
    });
    const parentWithLoadedChild = createTask({
      id: 'parent-1',
      show_sub_tasks: true,
      sub_tasks: [child],
      estimated_cost: 100,
    });

    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });

    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([parentWithLoadedChild]),
    });

    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: true,
      })
    );

    // Next silent refresh returns parent-only response with updated rate-card cost
    const updatedParentFromServer = createTask({
      id: 'parent-1',
      estimated_cost: 250,
      total_budget: 250,
      variance: -250,
      sub_tasks: undefined,
    });

    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([updatedParentFromServer]),
    });

    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: false,
      })
    );

    const task = store.getState().projectFinancesReducer.taskGroups[0].tasks[0];
    expect(task.sub_tasks).toBeUndefined();
    expect(task.show_sub_tasks).toBe(false);
    expect(task.estimated_cost).toBe(250);
  });

  it('ignores superseded silent refresh responses when group or filter changes', async () => {
    let resolveStale!: (value: { done: boolean; body: IProjectFinanceResponse }) => void;
    vi.mocked(projectFinanceApiService.getProjectTasks).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveStale = resolve;
        })
    );

    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    const stalePromise = store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: false,
      })
    );

    store.dispatch(setActiveGroup('phases'));
    store.dispatch(setBillableFilter('all'));

    resolveStale({
      done: true,
      body: createResponse([createTask({ id: 'stale-task' })], 'project-1', 'status-stale'),
    });
    await stalePromise;

    expect(store.getState().projectFinancesReducer.taskGroups).toEqual([]);
  });

  it('ignores superseded silent refresh even when selection returns to original value', async () => {
    let resolveFirst!: (value: { done: boolean; body: IProjectFinanceResponse }) => void;
    vi.mocked(projectFinanceApiService.getProjectTasks).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveFirst = resolve;
        })
    );

    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    const firstPromise = store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: false,
      })
    );

    // Toggle away and back before the first request settles
    store.dispatch(setActiveGroup('phases'));
    store.dispatch(setActiveGroup('status'));

    resolveFirst({
      done: true,
      body: createResponse([createTask({ id: 'old-task' })]),
    });
    await firstPromise;

    expect(store.getState().projectFinancesReducer.taskGroups).toEqual([]);
  });

  it('attaches refetched subtasks for matching project and billable filter', async () => {
    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([createTask({ id: 'parent-1', sub_tasks_count: 1 })]),
    });
    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: true,
      })
    );

    vi.mocked(projectFinanceApiService.getSubTasks).mockResolvedValueOnce({
      done: true,
      body: [createTask({ id: 'sub-1', sub_tasks_count: 0, estimated_cost: 300 })],
    });
    await store.dispatch(
      fetchSubTasks({
        projectId: 'project-1',
        parentTaskId: 'parent-1',
        billableFilter: 'billable',
      })
    );

    const parent = store.getState().projectFinancesReducer.taskGroups[0].tasks[0];
    expect(parent.show_sub_tasks).toBe(true);
    expect(parent.sub_tasks).toHaveLength(1);
    expect(parent.estimated_cost).toBe(300);
  });
});
