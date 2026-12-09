import { render, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RecurringTasksPage from './RecurringTasksPage';
import { SocketEvents } from '@/shared/socket-events';
import type { IRecurringTaskRow } from '@/api/tasks/recurring-tasks-list.api.service';

const mocks = vi.hoisted(() => {
  class FakeSocket {
    listeners = new Map<string, Set<(data: unknown) => void>>();
    on(event: string, handler: (data: unknown) => void) {
      if (!this.listeners.has(event)) this.listeners.set(event, new Set());
      this.listeners.get(event)!.add(handler);
    }
    off(event: string, handler: (data: unknown) => void) {
      this.listeners.get(event)?.delete(handler);
    }
    emit(event: string, data: unknown) {
      this.listeners.get(event)?.forEach(handler => handler(data));
    }
  }

  return {
    getRecurringTasks: vi.fn(),
    socket: new FakeSocket(),
    state: {
      taskDrawerReducer: { showTaskDrawer: false, selectedTaskId: null as string | null },
    },
  };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => null }) }));
vi.mock('@/utils/subscription-utils', () => ({
  canUseFeature: () => true,
  hasBusinessFeatureAccess: () => true,
}));
vi.mock('@/components/upgrade/FeatureUpgradePreview', () => ({
  useUpgradeMaskBackground: () => '',
  UpgradeOverlayCard: () => null,
}));
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: mocks.socket }) }));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));
vi.mock('@components/task-drawer/task-drawer', () => ({ default: () => null }));
vi.mock('@/components/recurring-tasks/RecurringTasksFilters', () => ({ RecurringTasksFilters: () => null }));
vi.mock('@/components/recurring-tasks/RecurringTasksTable', () => ({
  RecurringTasksTable: ({ tasks, loading }: { tasks: IRecurringTaskRow[]; loading: boolean }) => (
    <div>
      <div data-testid="loading">{String(loading)}</div>
      {tasks.map(task => (
        <div key={task.id} data-testid={`task-${task.id}`}>
          <span data-testid={`name-${task.id}`}>{task.name}</span>
          <span data-testid={`priority-${task.id}`}>{task.priority_name}</span>
          <span data-testid={`est-${task.id}`}>{task.est_time_string}</span>
          <span data-testid={`assignees-${task.id}`}>
            {task.assignees.map(a => a.name).join(',')}
          </span>
        </div>
      ))}
    </div>
  ),
}));
vi.mock('@/api/tasks/recurring-tasks-list.api.service', () => ({
  recurringTasksListApiService: { getRecurringTasks: (...args: unknown[]) => mocks.getRecurringTasks(...args) },
}));

const taskRow = (overrides: Partial<IRecurringTaskRow> = {}): IRecurringTaskRow => ({
  id: 't1',
  name: 'Original name',
  task_key: 'KEY-1',
  total_minutes: 0,
  est_time_string: '0h 0m',
  project_id: 'p1',
  project_name: 'Project',
  project_color: '#000',
  priority_id: 'pr1',
  priority_name: 'High',
  priority_color: '#f00',
  priority_color_dark: null,
  assignees: [],
  schedule_id: 's1',
  schedule_type: 'daily',
  days_of_week: null,
  day_of_month: null,
  date_of_month: null,
  week_of_month: null,
  interval_days: null,
  interval_weeks: null,
  interval_months: null,
  is_active: true,
  start_date: null,
  end_date: null,
  recurring_mode: 'create_task',
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.socket.listeners.clear();
  mocks.state.taskDrawerReducer = { showTaskDrawer: false, selectedTaskId: null };
});

describe('RecurringTasksPage real-time sync', () => {
  it('patches the task name in place when TASK_NAME_CHANGE arrives, with no re-fetch', async () => {
    mocks.getRecurringTasks.mockResolvedValue({ done: true, body: { data: [taskRow()], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);
    expect((await findByTestId('name-t1')).textContent).toBe('Original name');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);

    act(() => {
      mocks.socket.emit(SocketEvents.TASK_NAME_CHANGE.toString(), { id: 't1', name: 'Edited name' });
    });

    expect((await findByTestId('name-t1')).textContent).toBe('Edited name');
    // Still just the initial load — the row was patched locally, not refetched.
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);
  });

  it('patches priority fields in place when TASK_PRIORITY_CHANGE arrives', async () => {
    mocks.getRecurringTasks.mockResolvedValue({ done: true, body: { data: [taskRow()], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);
    await findByTestId('priority-t1');

    act(() => {
      mocks.socket.emit(SocketEvents.TASK_PRIORITY_CHANGE.toString(), {
        id: 't1',
        priority_id: 'pr2',
        priority_name: 'Low',
        color_code: '#0f0',
        color_code_dark: '#0a0',
      });
    });

    expect((await findByTestId('priority-t1')).textContent).toBe('Low');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);
  });

  it('patches the formatted estimate in place when TASK_TIME_ESTIMATION_CHANGE arrives', async () => {
    mocks.getRecurringTasks.mockResolvedValue({ done: true, body: { data: [taskRow()], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);
    await findByTestId('est-t1');

    act(() => {
      mocks.socket.emit(SocketEvents.TASK_TIME_ESTIMATION_CHANGE.toString(), { id: 't1', total_minutes: 150 });
    });

    expect((await findByTestId('est-t1')).textContent).toBe('2h 30m');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);
  });

  it('patches assignees in place when QUICK_ASSIGNEES_UPDATE arrives', async () => {
    mocks.getRecurringTasks.mockResolvedValue({ done: true, body: { data: [taskRow()], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);
    await findByTestId('assignees-t1');

    act(() => {
      mocks.socket.emit(SocketEvents.QUICK_ASSIGNEES_UPDATE.toString(), {
        id: 't1',
        assignee_names: [{ team_member_id: 'm1', name: 'Jane Doe', avatar_url: '' }],
      });
    });

    expect((await findByTestId('assignees-t1')).textContent).toBe('Jane Doe');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);
  });

  it('ignores socket events for tasks that are not in the currently loaded page', async () => {
    mocks.getRecurringTasks.mockResolvedValue({ done: true, body: { data: [taskRow()], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);
    await findByTestId('name-t1');

    act(() => {
      mocks.socket.emit(SocketEvents.TASK_NAME_CHANGE.toString(), { id: 'not-visible', name: 'Should not appear' });
    });

    expect((await findByTestId('name-t1')).textContent).toBe('Original name');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);
  });

  it('silently re-fetches without showing the loading state when the drawer closes after a schedule edit', async () => {
    mocks.getRecurringTasks
      .mockResolvedValueOnce({ done: true, body: { data: [taskRow()], total: 1 } })
      .mockResolvedValueOnce({ done: true, body: { data: [taskRow({ schedule_type: 'weekly' })], total: 1 } });

    const { findByTestId, rerender } = render(<RecurringTasksPage />);
    await findByTestId('name-t1');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);

    mocks.state.taskDrawerReducer = { showTaskDrawer: true, selectedTaskId: 't1' };
    rerender(<RecurringTasksPage />);

    mocks.state.taskDrawerReducer = { showTaskDrawer: false, selectedTaskId: 't1' };
    await act(async () => {
      rerender(<RecurringTasksPage />);
    });

    await act(async () => {});

    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(2);
    // The silent re-fetch never flips the loading flag, so no skeleton/flicker is shown.
    expect((await findByTestId('loading')).textContent).toBe('false');
  });
});
