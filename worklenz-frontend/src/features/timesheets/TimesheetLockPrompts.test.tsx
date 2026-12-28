import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { axe } from 'vitest-axe';

const runtime = vi.hoisted(() => {
  const listeners = new Map<string, (data: unknown) => void>();
  return {
    listeners,
    dispatch: vi.fn(),
    socket: {
      emit: vi.fn(),
      on: vi.fn((event: string, handler: (data: unknown) => void) => listeners.set(event, handler)),
      off: vi.fn((event: string) => listeners.delete(event)),
    },
  };
});

vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: runtime.socket }) }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => runtime.dispatch }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({ id: 'u1' }) }) }));
vi.mock('@/features/tasks/tasks.slice', () => ({
  updateTaskTimeTracking: (payload: unknown) => ({ type: 'timer/set', payload }),
}));
vi.mock('@/utils/errorLogger', () => ({ default: { error: vi.fn() } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: Record<string, string>) =>
      options.defaultValue.replace(/{{(\w+)}}/g, (_, name) => options[name]),
  }),
}));

import { SocketEvents } from '@/shared/socket-events';
import { announceLockedWeek } from './locked-week';
import { TimesheetLockPrompts } from './TimesheetLockPrompts';

const STOP = SocketEvents.TASK_TIMER_STOP.toString();
const push = (event: string, payload: unknown) => act(() => runtime.listeners.get(event)?.(payload));
const refusedStop = (extra: Record<string, unknown> = {}) => ({
  task_id: 'task',
  code: 'TIMESHEET_LOCKED',
  timesheetStatus: 'submitted',
  canSaveToday: true,
  weekStart: '2026-12-12',
  start_time: '2026-12-18T10:00:00.000Z',
  ...extra,
});
const sent = () => runtime.socket.emit.mock.calls.map(([, body]) => JSON.parse(body as string));
const open = () =>
  render(
    <MemoryRouter>
      <TimesheetLockPrompts />
    </MemoryRouter>
  );

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('timer stop refused', () => {
  it('asks what to do and keeps the timer on screen', async () => {
    open();
    await push(STOP, refusedStop());
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'This timer started in a week that is already submitted. Save the time to today instead?'
    );
    expect(runtime.dispatch).toHaveBeenCalledWith({
      type: 'timer/set',
      payload: { taskId: 'task', timeTracking: Date.parse('2026-12-18T10:00:00.000Z') },
    });
    expect(sent()).toEqual([]);
  });

  it('Save to today stops with save_today', async () => {
    open();
    await push(STOP, refusedStop({ timesheetStatus: 'approved' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('already approved');
    await userEvent.click(screen.getByRole('button', { name: 'Save to today' }));
    expect(sent()).toEqual([{ task_id: 'task', save_today: true }]);
  });

  it('Discard needs a confirmation', async () => {
    open();
    await push(STOP, refusedStop());
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.getByText('The time it recorded will be lost.')).toBeInTheDocument();
    expect(sent()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await userEvent.click(screen.getByRole('button', { name: 'Discard time' }));
    expect(sent()).toEqual([{ task_id: 'task', discard: true }]);
  });

  it('Cancel sends nothing', async () => {
    open();
    await push(STOP, refusedStop());
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sent()).toEqual([]);
  });

  it('when today is locked too, offers no Save to today', async () => {
    open();
    await push(STOP, refusedStop({ canSaveToday: false }));
    expect(await screen.findByRole('dialog')).toHaveTextContent("Today's week is locked too");
    expect(screen.queryByRole('button', { name: 'Save to today' })).not.toBeInTheDocument();
  });

  it('ignores an ordinary stop', async () => {
    open();
    await push(STOP, { task_id: 'task' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    const { baseElement } = open();
    await push(STOP, refusedStop());
    await screen.findByRole('dialog');
    expect(await axe(baseElement, { rules: { region: { enabled: false } } })).toHaveNoViolations();
  });
});

describe('timer start refused', () => {
  const refusal = { task_id: 'task', code: 'TIMESHEET_LOCKED', timesheetStatus: 'submitted', weekStart: '2026-12-12' };

  it('says why, with a link to the week', async () => {
    open();
    await push('timer-error', { ...refusal, openable: true });
    expect(await screen.findByText(/is submitted\. Recall it to make changes\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open week' })).toHaveAttribute(
      'href',
      '/worklenz/home/my-timesheet?week=2026-12-12'
    );
  });

  it('ignores other timer errors', async () => {
    open();
    await push('timer-error', { task_id: 'task', message: 'Project has not started' });
    expect(screen.queryByText(/Recall it/)).not.toBeInTheDocument();
  });
});

describe('time-log write refused', () => {
  it("takes the announcement and words someone else's week without a link", async () => {
    open();
    let taken = false;
    act(() => {
      taken = announceLockedWeek({
        weekStart: '2026-12-12',
        status: 'approved',
        ownerId: 'u2',
        ownerName: 'Mia',
        openable: true,
      });
    });
    expect(taken).toBe(true);
    expect(await screen.findByText(/This entry is in Mia's week of .* which is approved\./)).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
