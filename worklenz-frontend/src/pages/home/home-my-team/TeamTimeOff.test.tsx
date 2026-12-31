import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import dayjs from 'dayjs';
import TeamTimeOff from './TeamTimeOff';

// No i18n instance in tests: resolve each key to its `defaultValue`, interpolating {{vars}}.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options: Record<string, unknown> = {}) =>
      String(options.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) =>
        String(options[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

const api = vi.hoisted(() => ({
  loadAffected: vi.fn(),
  timeOffQuery: vi.fn(),
  reject: vi.fn(),
  approve: vi.fn(),
  conflicts: { value: [] as unknown[] },
}));
vi.mock('@/api/schedule/scheduleApi', () => ({
  useFetchTimeOffQuery: api.timeOffQuery,
  useFetchWorkingCalendarQuery: () => ({ data: undefined }),
  useRejectTimeOffMutation: () => [api.reject, { isLoading: false }],
  useApproveTimeOffMutation: () => [api.approve, { isLoading: false }],
  useCancelTimeOffMutation: () => [vi.fn(), { isLoading: false }],
  useFetchTimeOffCancelPreviewQuery: () => ({ data: undefined, isFetching: false }),
  // a stable trigger, like RTK Query's
  useFetchTimeOffConflictsQuery: () => ({ data: { body: api.conflicts.value } }),
}));
vi.mock('./time-off/ResolveTasksDrawer', () => ({
  default: (props: { entry: { id: string } | null; mode: string }) =>
    props.entry ? <div data-testid="drawer">{`${props.mode}:${props.entry.id}`}</div> : null,
}));
vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { getAll: vi.fn().mockResolvedValue({ body: [] }) },
}));
vi.mock('@/components/CustomAvatar', () => ({ default: () => null }));
vi.mock('@/components/schedule/task-timeline/TimeOffCalendar', () => ({
  default: ({ visible, initialEditingEntry }: { visible: boolean; initialEditingEntry?: { id: string } | null }) =>
    visible ? <div data-testid="form">{initialEditingEntry ? `editing ${initialEditingEntry.id}` : 'new'}</div> : null,
}));

const role = vi.hoisted(() => ({ value: { isApprover: false, ownMemberId: 'tm-me', ownName: 'Me', ownEmail: 'me@x.test' } }));
vi.mock('@/hooks/useTimeOffRole', () => ({ useTimeOffRole: () => role.value }));

const day = (offset: number) => dayjs().add(offset, 'day').format('YYYY-MM-DD');

const entry = (id: string, name: string, start: number, end: number, extra: Record<string, unknown> = {}) => ({
  id,
  team_member_id: `tm-${id}`,
  member_name: name,
  member_email: `${id}@example.com`,
  member_avatar: null,
  start_date: day(start),
  end_date: day(end),
  reason: null,
  is_full_day: true,
  hours_off: null,
  type: 'vacation',
  status: 'approved',
  ...extra,
});

const queryReturns = (body: unknown[]) =>
  api.timeOffQuery.mockReturnValue({ data: { body }, isLoading: false, isError: false, refetch: vi.fn() });

const countFor = (title: string) =>
  within(screen.getByText(title).closest('.ant-statistic') as HTMLElement).getByText(/^\d+$/)
    .textContent;

describe('TeamTimeOff', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  beforeEach(() => {
    api.timeOffQuery.mockReset();
    api.reject.mockReset();
    api.approve.mockReset();
    role.value = { isApprover: false, ownMemberId: 'tm-me', ownName: 'Me', ownEmail: 'me@x.test' };
    queryReturns([entry('a', 'Alice', 0, 2), entry('b', 'Bob', -10, -9)]);
  });

  describe('data window', () => {
    it('asks for every status inside a window of 30 days back and 180 ahead, plus all pending requests', () => {
      render(<TeamTimeOff />);

      expect(api.timeOffQuery).toHaveBeenCalledWith(
        { activeTeamOnly: true, status: 'all', startDate: day(-30), endDate: day(180) },
        expect.anything()
      );
      // an old request waiting for a decision is never lost to the window
      expect(api.timeOffQuery).toHaveBeenCalledWith({ activeTeamOnly: true, status: 'pending' }, expect.anything());
    });

    it('moves the start back by six months on "Show older"', async () => {
      render(<TeamTimeOff />);
      await userEvent.click(screen.getByText('Past'));
      await userEvent.click(screen.getByText('Show older'));

      expect(api.timeOffQuery).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'all', startDate: day(-210) }),
        expect.anything()
      );
    });
  });

  describe('counts and filters', () => {
    it('applies the member filter to the counts (Owner/Admin)', async () => {
      role.value = { ...role.value, isApprover: true };
      queryReturns([entry('a', 'Alice', 0, 2), entry('c', 'Carol', 0, 0)]);
      render(<TeamTimeOff />);
      expect(countFor('Off today')).toBe('2');

      await userEvent.click(screen.getByRole('combobox', { name: 'Member' }));
      await userEvent.click(screen.getByTitle('Carol'));

      expect(countFor('Off today')).toBe('1');
    });

    it('counts approved time off only', () => {
      queryReturns([entry('a', 'Alice', 0, 2), entry('p', 'Pat', 0, 0, { status: 'pending' }), entry('r', 'Rae', 0, 0, { status: 'rejected' })]);
      render(<TeamTimeOff />);

      expect(countFor('Off today')).toBe('1');
    });

    it('moves on to the next day at midnight', () => {
      vi.useFakeTimers();
      vi.setSystemTime(dayjs().startOf('day').add(23, 'hour').add(59, 'minute').toDate());
      queryReturns([entry('a', 'Alice', 0, 0)]);
      render(<TeamTimeOff />);
      expect(countFor('Off today')).toBe('1');

      act(() => {
        vi.advanceTimersByTime(2 * 60 * 1000);
      });

      expect(countFor('Off today')).toBe('0');
      expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    });

    it('shows upcoming time off first and past entries on request', async () => {
      render(<TeamTimeOff />);

      expect(screen.getByText('Alice')).toBeInTheDocument();
      expect(screen.getByText('3 days')).toBeInTheDocument();
      expect(screen.queryByText('Bob')).not.toBeInTheDocument();

      await userEvent.click(screen.getByText('Past'));

      expect(screen.getByText('Bob')).toBeInTheDocument();
      expect(screen.queryByText('Alice')).not.toBeInTheDocument();
    });

    it('filters by status', async () => {
      queryReturns([entry('a', 'Alice', 1, 2), entry('r', 'Rae', 1, 2, { status: 'rejected', decision_note: 'busy week' })]);
      render(<TeamTimeOff />);
      expect(screen.getByText('Alice')).toBeInTheDocument();
      expect(screen.getByText('Rae')).toBeInTheDocument();
      expect(screen.getByText('“busy week”')).toBeInTheDocument();

      await userEvent.click(screen.getByTitle('Rejected'));

      expect(screen.queryByText('Alice')).not.toBeInTheDocument();
      expect(screen.getByText('Rae')).toBeInTheDocument();
    });
  });

  describe('as a member', () => {
    it('requests time off, sees no approver controls, and acts only on their own pending request', async () => {
      queryReturns([
        entry('me', 'Me', 5, 6, { status: 'pending', team_member_id: 'tm-me' }),
        entry('x', 'Xavier', 5, 6, { status: 'pending', team_member_id: 'tm-x' }),
      ]);
      render(<TeamTimeOff />);

      expect(screen.getByRole('button', { name: 'Request time off' })).toBeInTheDocument();
      expect(screen.queryByText('Pending requests')).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Member' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();

      const myRow = screen.getByText('Me', { selector: '.ant-typography strong, strong' }).closest('tr') as HTMLElement;
      expect(within(myRow).getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      expect(within(myRow).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

      const otherRow = screen.getByText('Xavier').closest('tr') as HTMLElement;
      expect(within(otherRow).queryByRole('button')).not.toBeInTheDocument();
    });

    it('opens the request form from the button', async () => {
      render(<TeamTimeOff />);
      await userEvent.click(screen.getByRole('button', { name: 'Request time off' }));

      expect(screen.getByTestId('form')).toHaveTextContent('new');
    });
  });

  describe('as Owner/Admin', () => {
    beforeEach(() => {
      role.value = { ...role.value, isApprover: true };
    });

    it('starts on the pending requests, counts them with the overdue ones, and offers the decision buttons', () => {
      queryReturns([
        entry('p1', 'Pat', 3, 4, { status: 'pending' }),
        entry('p2', 'Quinn', -2, 1, { status: 'pending', is_overdue: true }),
        entry('a', 'Alice', 3, 4),
      ]);
      render(<TeamTimeOff />);

      expect(countFor('Pending requests')).toBe('2');
      expect(screen.getByText('1 overdue')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add time off' })).toBeInTheDocument();
      expect(screen.getByText('Pat')).toBeInTheDocument();
      expect(screen.getByText('Quinn')).toBeInTheDocument();
      expect(screen.getByText('Overdue')).toBeInTheDocument();
      expect(screen.queryByText('Alice')).not.toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(2);
      expect(screen.getAllByRole('button', { name: 'Reject' })).toHaveLength(2);
    });

    it('rejecting needs a note', async () => {
      queryReturns([entry('p1', 'Pat', 3, 4, { status: 'pending' })]);
      api.reject.mockReturnValue({ unwrap: () => Promise.resolve({}) });
      render(<TeamTimeOff />);

      await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
      const dialog = screen.getByRole('dialog');
      const rejectButton = within(dialog).getByRole('button', { name: 'Reject' });
      expect(rejectButton).toBeDisabled();

      await userEvent.type(within(dialog).getByRole('textbox', { name: 'Note' }), '  Release week ');
      expect(rejectButton).toBeEnabled();
      await userEvent.click(rejectButton);

      expect(api.reject).toHaveBeenCalledWith({ id: 'p1', note: 'Release week' });
    });

    it('approving opens the task drawer instead of deciding straight away', async () => {
      queryReturns([entry('p1', 'Pat', 3, 4, { status: 'pending' })]);
      render(<TeamTimeOff />);

      await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
      expect(screen.getByTestId('drawer')).toHaveTextContent('approve:p1');
      expect(api.approve).not.toHaveBeenCalled();
    });

    it('offers "Resolve conflicts" on approved leave that still has open tasks', async () => {
      api.conflicts.value = [{ id: 'a1', team_member_id: 'm', start_date: '', end_date: '', conflicting_tasks_count: 3 }];
      queryReturns([entry('a1', 'Ann', 3, 4, { status: 'approved' })]);
      render(<TeamTimeOff />);

      await userEvent.click(screen.getByTitle('Approved'));
      await userEvent.click(screen.getByRole('button', { name: 'Resolve 3 conflicts' }));
      expect(screen.getByTestId('drawer')).toHaveTextContent('resolve:a1');
      api.conflicts.value = [];
    });
  });
});
