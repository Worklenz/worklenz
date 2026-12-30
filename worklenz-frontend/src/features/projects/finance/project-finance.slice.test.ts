import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import reducer, {
  fetchProjectFinances,
  fetchProjectFinancesSilent,
  fetchSubTasks,
  setActiveGroup,
  setBillableFilter,
  updateFinanceProjectCurrency,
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

  it('ignores stale fetchSubTasks responses superseded by a newer request for the same parent', async () => {
    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([createTask({ id: 'parent-1', sub_tasks_count: 1, estimated_cost: 100 })]),
    });
    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: true,
      })
    );

    let resolveStale!: (value: { done: boolean; body: IProjectFinanceTask[] }) => void;
    let resolveFresh!: (value: { done: boolean; body: IProjectFinanceTask[] }) => void;
    vi.mocked(projectFinanceApiService.getSubTasks)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveStale = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFresh = resolve;
          })
      );

    const stalePromise = store.dispatch(
      fetchSubTasks({ projectId: 'project-1', parentTaskId: 'parent-1', billableFilter: 'billable' })
    );
    const freshPromise = store.dispatch(
      fetchSubTasks({ projectId: 'project-1', parentTaskId: 'parent-1', billableFilter: 'billable' })
    );

    resolveFresh({
      done: true,
      body: [createTask({ id: 'sub-1', sub_tasks_count: 0, estimated_cost: 400 })],
    });
    await freshPromise;

    resolveStale({
      done: true,
      body: [createTask({ id: 'sub-1', sub_tasks_count: 0, estimated_cost: 50 })],
    });
    await stalePromise;

    const state = store.getState().projectFinancesReducer;
    const parent = state.taskGroups[0].tasks[0];
    expect(parent.estimated_cost).toBe(400);
    expect(state.latestSubTaskRequestIds).toEqual({});
  });

  it('clears latestSubTaskRequestIds on parent silent refresh so prior in-flight children are dropped', async () => {
    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([createTask({ id: 'parent-1', sub_tasks_count: 1, estimated_cost: 100 })]),
    });
    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: true,
      })
    );

    let resolveInFlightSubTasks!: (value: { done: boolean; body: IProjectFinanceTask[] }) => void;
    vi.mocked(projectFinanceApiService.getSubTasks).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveInFlightSubTasks = resolve;
        })
    );

    const inFlightSubTaskPromise = store.dispatch(
      fetchSubTasks({ projectId: 'project-1', parentTaskId: 'parent-1', billableFilter: 'billable' })
    );
    expect(store.getState().projectFinancesReducer.latestSubTaskRequestIds['parent-1']).toBeDefined();

    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([createTask({ id: 'parent-1', sub_tasks_count: 1, estimated_cost: 500 })]),
    });
    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: false,
      })
    );
    expect(store.getState().projectFinancesReducer.latestSubTaskRequestIds).toEqual({});

    resolveInFlightSubTasks({
      done: true,
      body: [createTask({ id: 'sub-1', sub_tasks_count: 0, estimated_cost: 99 })],
    });
    await inFlightSubTaskPromise;

    const parent = store.getState().projectFinancesReducer.taskGroups[0].tasks[0];
    expect(parent.estimated_cost).toBe(500);
    expect(parent.sub_tasks).toBeUndefined();
  });

  it('clears latestSubTaskRequestIds on matching rejected fetchSubTasks', async () => {
    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    vi.mocked(projectFinanceApiService.getSubTasks).mockRejectedValueOnce(new Error('network'));

    await store.dispatch(
      fetchSubTasks({ projectId: 'project-1', parentTaskId: 'parent-1', billableFilter: 'billable' })
    );

    expect(store.getState().projectFinancesReducer.latestSubTaskRequestIds).toEqual({});
  });

  it('updates cached finance project currency only when projectId matches', async () => {
    const store = configureStore({ reducer: { projectFinancesReducer: reducer } });
    vi.mocked(projectFinanceApiService.getProjectTasks).mockResolvedValueOnce({
      done: true,
      body: createResponse([createTask()], 'project-1'),
    });
    await store.dispatch(
      fetchProjectFinancesSilent({
        projectId: 'project-1',
        groupBy: 'status',
        billableFilter: 'billable',
        resetExpansions: true,
      })
    );

    store.dispatch(updateFinanceProjectCurrency({ projectId: 'other-project', currency: 'GBP' }));
    expect(store.getState().projectFinancesReducer.project?.currency).toBe('USD');

    store.dispatch(updateFinanceProjectCurrency({ projectId: 'project-1', currency: 'EUR' }));
    expect(store.getState().projectFinancesReducer.project?.currency).toBe('EUR');
  });
});

describe('projectFinancesSlice overlapping requests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createStore = () => configureStore({ reducer: { projectFinancesReducer: reducer } });
  const selection = { groupBy: 'status', billableFilter: 'billable' } as const;

  const deferTasks = () => {
    let resolve!: (projectId: string) => void;
    let reject!: () => void;
    vi.mocked(projectFinanceApiService.getProjectTasks).mockReturnValueOnce(
      new Promise((res, rej) => {
        resolve = projectId => res({ done: true, body: createResponse([createTask()], projectId) });
        reject = () => rej(new Error('failed'));
      })
    );
    return { resolve: (projectId = 'project-1') => resolve(projectId), reject: () => reject() };
  };

  it('keeps a full fetch when a later silent refresh fails', async () => {
    const store = createStore();
    const full = deferTasks();
    const silent = deferTasks();
    const fullRequest = store.dispatch(
      fetchProjectFinances({ projectId: 'project-1', ...selection })
    );
    const silentRequest = store.dispatch(
      fetchProjectFinancesSilent({ projectId: 'project-1', ...selection })
    );

    full.resolve();
    await fullRequest;
    silent.reject();
    await silentRequest;

    expect(store.getState().projectFinancesReducer.taskGroups).toHaveLength(1);
    expect(store.getState().projectFinancesReducer.loading).toBe(false);
  });

  it('applies a silent refresh for the requested project before its full fetch finishes', async () => {
    const store = createStore();
    const first = deferTasks();
    const firstRequest = store.dispatch(
      fetchProjectFinances({ projectId: 'project-1', ...selection })
    );
    first.resolve();
    await firstRequest;

    const full = deferTasks();
    const silent = deferTasks();
    const fullRequest = store.dispatch(
      fetchProjectFinances({ projectId: 'project-2', ...selection })
    );
    const silentRequest = store.dispatch(
      fetchProjectFinancesSilent({ projectId: 'project-2', ...selection })
    );
    silent.resolve('project-2');
    await silentRequest;
    expect(store.getState().projectFinancesReducer.project?.id).toBe('project-2');

    full.resolve('project-2');
    await fullRequest;
    expect(store.getState().projectFinancesReducer.project?.id).toBe('project-2');
  });

  it('keeps a child request that started after the parent refresh', async () => {
    const store = createStore();
    const parents = deferTasks();
    const parentRequest = store.dispatch(
      fetchProjectFinancesSilent({ projectId: 'project-1', ...selection })
    );
    vi.mocked(projectFinanceApiService.getSubTasks).mockReturnValueOnce(new Promise(() => {}));
    store.dispatch(
      fetchSubTasks({
        projectId: 'project-1',
        parentTaskId: 'task-1',
        billableFilter: 'billable',
      })
    );

    parents.resolve();
    await parentRequest;

    expect(store.getState().projectFinancesReducer.latestSubTaskRequestIds['task-1']).toBeDefined();
  });
});
