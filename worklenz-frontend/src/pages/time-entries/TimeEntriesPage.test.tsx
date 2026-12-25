import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TimeEntriesPage from './TimeEntriesPage';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  getCurrentSession: vi.fn(),
  getMyContext: vi.fn(),
  getMyTimeLogEntries: vi.fn(),
  getMySummary: vi.fn(),
  updateMyPreferences: vi.fn(),
  getApiClient: vi.fn(),
  state: {
    taskDrawerReducer: {
      selectedTaskId: undefined,
      showTaskDrawer: false,
      taskFormViewModel: undefined,
    },
    taskManagement: { entities: {} },
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('react-router-dom', () => {
  const searchParams = new URLSearchParams();
  return {
    useSearchParams: () => [
      searchParams,
      (updater: URLSearchParams | ((prev: URLSearchParams) => URLSearchParams)) => {
        if (typeof updater === 'function') updater(new URLSearchParams(searchParams));
      },
    ],
  };
});

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: mocks.getCurrentSession }),
}));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  toggleUpgradeModal: () => ({ type: 'adminCenterReducer/toggleUpgradeModal' }),
}));
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: null }) }));
vi.mock('@/hooks/useProjectRoomSync', () => ({
  useProjectRoomSync: vi.fn(),
  projectIdsFromTasks: () => new Set<string>(),
}));

vi.mock('@/api/tasks/task-time-logs.api.service', () => ({
  taskTimeLogsApiService: {
    getMyContext: mocks.getMyContext,
    getMyTimeLogEntries: mocks.getMyTimeLogEntries,
    getMyGroupedEntries: vi
      .fn()
      .mockResolvedValue({ done: true, body: { groups: [], total_groups: 0 } }),
    getMySummary: mocks.getMySummary,
    getMyFilterOptions: vi.fn().mockResolvedValue({ done: true, body: { statuses: [] } }),
    updateMyPreferences: mocks.updateMyPreferences,
    exportMyTimeLogEntriesCsv: vi.fn(),
  },
}));
vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { getAll: vi.fn().mockResolvedValue({ done: true, body: [] }) },
}));
vi.mock('@/api/clients/clients.api.service', () => ({
  clientsApiService: { getClientsLookup: vi.fn().mockResolvedValue({ done: true, body: [] }) },
}));
vi.mock('@/api/api-client', () => ({ default: { get: mocks.getApiClient } }));

vi.mock('@/components/time-entries/TimeEntriesSummaryBar', () => ({
  TimeEntriesSummaryBar: () => null,
}));
vi.mock('@/components/time-entries/TimeEntriesFilters', () => ({
  TimeEntriesFilters: () => null,
}));
vi.mock('@/components/time-entries/TimeEntriesGroupedList', () => ({
  TimeEntriesGroupedList: () => null,
}));
vi.mock('@/components/time-entries/TimeEntriesLogTable', () => ({
  TimeEntriesLogTable: ({ onLogTime }: { onLogTime: () => void }) => (
    <button onClick={onLogTime}>Empty table log time</button>
  ),
}));
vi.mock('@/components/time-entries/LogTimeModal', () => ({
  LogTimeModal: ({ open }: { open: boolean }) =>
    open ? <div role="dialog">Log time modal</div> : null,
}));
vi.mock('@components/task-drawer/task-drawer', () => ({ default: () => null }));

const renderPage = async () => {
  render(<TimeEntriesPage />);
  await screen.findByRole('button', { name: 'Empty table log time' });
};

const freeWithTimeLoggingEntitlement = () => ({
  subscription_type: 'FREE',
  business_plan_override: true,
  entitlements: {
    tier: 'business',
    features: ['time_logging'],
    guest_limit: -1,
    seat_limit: -1,
    primary_source: 'override',
    enforced: true,
  },
});

describe('TimeEntriesPage log-time plan gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentSession.mockReturnValue({ subscription_type: 'PADDLE' });
    mocks.getMyContext.mockResolvedValue({
      done: true,
      body: {
        visibility_scope: { has_expanded_scope: false },
        preferences: { group_by: 'none', scope: 'my' },
      },
    });
    mocks.getMyTimeLogEntries.mockResolvedValue({ done: true, body: { logs: [], total: 0 } });
    mocks.getMySummary.mockResolvedValue({ done: true, body: {} });
    mocks.updateMyPreferences.mockResolvedValue({ done: true, body: {} });
    mocks.getApiClient.mockResolvedValue({ data: { body: [] } });
  });

  it('uses the same click-time free-plan check for the header and empty-table buttons', async () => {
    await renderPage();
    mocks.getCurrentSession.mockReturnValue({ subscription_type: 'FREE' });

    fireEvent.click(screen.getByRole('button', { name: 'Empty table log time' }));
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    mocks.dispatch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'plus Log time' }));
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('still opens the log-time modal for paid users', async () => {
    await renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Empty table log time' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mocks.dispatch).not.toHaveBeenCalledWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
  });

  it('opens the log-time modal when enforced entitlements grant time logging despite a Free license key', async () => {
    mocks.getCurrentSession.mockReturnValue(freeWithTimeLoggingEntitlement());
    await renderPage();

    fireEvent.click(screen.getByRole('button', { name: 'Empty table log time' }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(mocks.dispatch).not.toHaveBeenCalledWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
  });
});
