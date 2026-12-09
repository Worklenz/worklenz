import { render, act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RecurringTasksPage from './RecurringTasksPage';
import { SocketEvents } from '@/shared/socket-events';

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
  RecurringTasksTable: ({ tasks }: { tasks: { id: string; name: string }[] }) => (
    <div data-testid="task-names">{tasks.map(task => task.name).join(',')}</div>
  ),
}));
vi.mock('@/api/tasks/recurring-tasks-list.api.service', () => ({
  recurringTasksListApiService: { getRecurringTasks: (...args: unknown[]) => mocks.getRecurringTasks(...args) },
}));

const taskRow = (name: string) => ({
  id: 't1',
  name,
  task_key: 'KEY-1',
  total_minutes: 0,
  est_time_string: '-',
  project_id: 'p1',
  project_name: 'Project',
  project_color: '#000',
  priority_id: 'pr1',
  priority_name: 'High',
  priority_color: '#f00',
  priority_color_dark: null,
  assignees: [],
  schedule_id: 's1',
  schedule_type: 'daily' as const,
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
  recurring_mode: 'create_task' as const,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.socket.listeners.clear();
  mocks.state.taskDrawerReducer = { showTaskDrawer: false, selectedTaskId: null };
});

describe('RecurringTasksPage real-time sync', () => {
  it('refetches the list when a visible task is edited from the task drawer via a socket event', async () => {
    mocks.getRecurringTasks
      .mockResolvedValueOnce({ done: true, body: { data: [taskRow('Original name')], total: 1 } })
      .mockResolvedValueOnce({ done: true, body: { data: [taskRow('Edited name')], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);

    const cell = await findByTestId('task-names');
    expect(cell.textContent).toBe('Original name');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);

    act(() => {
      mocks.socket.emit(SocketEvents.TASK_NAME_CHANGE.toString(), { id: 't1', name: 'Edited name' });
      vi.useFakeTimers();
    });
    await act(async () => {
      vi.advanceTimersByTime(400);
      vi.useRealTimers();
    });

    await findByTestId('task-names');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(2);
    expect(cell.textContent).toBe('Edited name');
  });

  it('ignores socket events for tasks that are not in the currently loaded page', async () => {
    mocks.getRecurringTasks.mockResolvedValue({ done: true, body: { data: [taskRow('Only task')], total: 1 } });

    const { findByTestId } = render(<RecurringTasksPage />);
    await findByTestId('task-names');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.useFakeTimers();
      mocks.socket.emit(SocketEvents.TASK_NAME_CHANGE.toString(), { id: 'not-visible', name: 'Should not trigger' });
      vi.advanceTimersByTime(400);
      vi.useRealTimers();
    });

    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);
  });

  it('refetches when the task drawer closes after editing the recurring schedule', async () => {
    mocks.getRecurringTasks
      .mockResolvedValueOnce({ done: true, body: { data: [taskRow('Task A')], total: 1 } })
      .mockResolvedValueOnce({ done: true, body: { data: [taskRow('Task A')], total: 1 } });

    const { findByTestId, rerender } = render(<RecurringTasksPage />);
    await findByTestId('task-names');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(1);

    mocks.state.taskDrawerReducer = { showTaskDrawer: true, selectedTaskId: 't1' };
    rerender(<RecurringTasksPage />);

    mocks.state.taskDrawerReducer = { showTaskDrawer: false, selectedTaskId: 't1' };
    await act(async () => {
      vi.useFakeTimers();
      rerender(<RecurringTasksPage />);
      vi.advanceTimersByTime(400);
      vi.useRealTimers();
    });

    await findByTestId('task-names');
    expect(mocks.getRecurringTasks).toHaveBeenCalledTimes(2);
  });
});
