import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const runtime = vi.hoisted(() => {
  const listeners = new Map<string, (data: unknown) => void>();
  return {
    listeners,
    dispatch: vi.fn(),
    onTimerChange: vi.fn(),
    socket: {
      emit: vi.fn(),
      on: vi.fn((event: string, handler: (data: unknown) => void) => listeners.set(event, handler)),
      off: vi.fn(),
    },
  };
});

vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: runtime.socket }) }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => runtime.dispatch }));
vi.mock('@/api/tasks/task-time-logs.api.service', () => ({ taskTimeLogsApiService: { getRunningTimers: vi.fn() } }));
vi.mock('@/features/tasks/tasks.slice', () => ({ updateTaskTimeTracking: (payload: unknown) => payload }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { SocketEvents } from '@/shared/socket-events';
import NavbarTimer from './NavbarTimer';

afterEach(() => cleanup());

describe('NavbarTimer in a locked week', () => {
  it('keeps the timer running when the stop is refused, and opens nothing itself', async () => {
    render(<NavbarTimer taskId="task" isRunning startTime={String(Date.now())} onTimerChange={runtime.onTimerChange} />);
    await act(async () =>
      runtime.listeners.get(SocketEvents.TASK_TIMER_STOP.toString())?.({ task_id: 'task', code: 'TIMESHEET_LOCKED' })
    );
    expect(runtime.onTimerChange).not.toHaveBeenCalled();
    expect(runtime.dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('button')).toHaveTextContent('');
    expect(screen.queryByRole('img', { name: 'play-circle' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
