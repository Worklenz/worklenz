import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NavbarTimer from './NavbarTimer';
import { SocketEvents } from '@/shared/socket-events';

const mocks = vi.hoisted(() => ({
  socket: {
    emit: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
  getRunningTimers: vi.fn(),
  getCurrentSession: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: mocks.socket }),
}));
vi.mock('@/api/tasks/task-time-logs.api.service', () => ({
  taskTimeLogsApiService: { getRunningTimers: mocks.getRunningTimers },
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: mocks.getCurrentSession }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  toggleUpgradeModal: () => ({ type: 'adminCenterReducer/toggleUpgradeModal' }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

const freeWithTimeEntitlements = (features: string[]) => ({
  subscription_type: 'FREE',
  business_plan_override: true,
  entitlements: {
    tier: 'business',
    features,
    guest_limit: -1,
    seat_limit: -1,
    primary_source: 'override',
    enforced: true,
  },
});

describe('NavbarTimer live-timer plan gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentSession.mockReturnValue({ subscription_type: 'PADDLE' });
    mocks.getRunningTimers.mockResolvedValue({ done: true, body: [] });
  });

  it('opens the upgrade modal and does not start a timer for Free users', () => {
    mocks.getCurrentSession.mockReturnValue({ subscription_type: 'FREE' });
    render(<NavbarTimer taskId="task-1" isRunning={false} />);

    fireEvent.click(screen.getByRole('button'));

    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
    expect(mocks.getRunningTimers).not.toHaveBeenCalled();
    expect(mocks.socket.emit).not.toHaveBeenCalled();
  });

  it('uses the live_timer entitlement for timer starts despite a Free license key', async () => {
    mocks.getCurrentSession.mockReturnValue(freeWithTimeEntitlements(['live_timer']));
    render(<NavbarTimer taskId="task-1" isRunning={false} />);

    fireEvent.click(screen.getByRole('button'));

    await waitFor(() =>
      expect(mocks.socket.emit).toHaveBeenCalledWith(
        SocketEvents.TASK_TIMER_START.toString(),
        JSON.stringify({ task_id: 'task-1' })
      )
    );
    expect(mocks.dispatch).not.toHaveBeenCalledWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
  });

  it('keeps the running-timer stop path available without a live_timer grant', () => {
    mocks.getCurrentSession.mockReturnValue({ subscription_type: 'FREE' });
    render(<NavbarTimer taskId="task-1" isRunning startTime={new Date().toISOString()} />);

    fireEvent.click(screen.getByRole('button'));

    expect(mocks.socket.emit).toHaveBeenCalledExactlyOnceWith(
      SocketEvents.TASK_TIMER_STOP.toString(),
      JSON.stringify({ task_id: 'task-1' })
    );
    expect(mocks.dispatch).not.toHaveBeenCalledWith({
      type: 'adminCenterReducer/toggleUpgradeModal',
    });
  });
});
