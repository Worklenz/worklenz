import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AffectedTask } from '@/api/schedule/scheduleApi';
import ResolveTasksDrawer from './ResolveTasksDrawer';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options: Record<string, unknown> = {}) =>
      String(options.defaultValue ?? key).replace(/\{\{(\w+)\}\}/g, (_, name) => String(options[name] ?? '')),
  }),
}));

const api = vi.hoisted(() => ({
  affected: { value: undefined as unknown },
  refetch: vi.fn(),
  approve: vi.fn(),
  resolve: vi.fn(),
}));
vi.mock('@/api/schedule/scheduleApi', () => ({
  useFetchTimeOffAffectedTasksQuery: () => ({
    data: api.affected.value,
    isFetching: false,
    isError: false,
    refetch: api.refetch,
  }),
  useApproveTimeOffMutation: () => [api.approve, { isLoading: false }],
  useResolveTimeOffMutation: () => [api.resolve, { isLoading: false }],
}));

const task = (id: string, extra: Partial<AffectedTask> = {}): AffectedTask =>
  ({
    task_id: id,
    name: `Task ${id}`,
    project_name: 'Proj',
    project_color: null,
    parent_task_name: null,
    start_date: '2026-03-02',
    end_date: '2026-03-03',
    is_recurring: false,
    has_logged_time: false,
    assignee_ids: ['a', 'b'],
    days: [{ date: '2026-03-02', co_assignees: [{ name: 'Bo', free_hours: 3 }] }],
    total_needed_hours: 4,
    redistribute: { available: true, fits: true, per_day: [] },
    free_members: [
      { member_id: 'f1', name: 'Full Frank', min_free_hours: 1, enough: false },
      { member_id: 'f2', name: 'Free Fay', min_free_hours: 8, enough: true },
    ],
    suggested: { action: 'cover_by_coassignee' },
    disabled_actions: [],
    existing_resolution: null,
    locked: false,
    ...extra,
  }) as unknown as AffectedTask;

const respond = (tasks: AffectedTask[]) => {
  api.affected.value = {
    body: {
      leave: { member: { name: 'Pat' }, start_date: '2026-03-02', end_date: '2026-03-03' },
      tasks,
      summary: { tasks_count: tasks.length, total_needed_hours: 4 },
    },
  };
};

const entry = { id: 'l1', member_name: 'Pat' };
const radio = (action: string, name: string) => screen.getByRole('radio', { name: `${action} ${name}` });

beforeEach(() => {
  api.approve.mockReset();
  api.resolve.mockReset();
  api.refetch.mockReset();
  api.approve.mockReturnValue({ unwrap: () => Promise.resolve({ body: {} }) });
  api.resolve.mockReturnValue({ unwrap: () => Promise.resolve({ body: {} }) });
});

describe('ResolveTasksDrawer', () => {
  it('starts on the suggested action and sends it on approval with the note', async () => {
    respond([task('t1')]);
    const onClose = vi.fn();
    render(<ResolveTasksDrawer entry={entry} mode="approve" onClose={onClose} />);

    expect(radio('Cover by co-assignee', 'Task t1')).toBeChecked();
    await userEvent.type(screen.getByRole('textbox', { name: 'Note' }), 'Enjoy');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm approval' }));

    expect(api.approve).toHaveBeenCalledWith({
      id: 'l1',
      note: 'Enjoy',
      resolutions: [{ task_id: 't1', action: 'cover_by_coassignee' }],
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('disables an action that cannot be used and says why', () => {
    respond([task('t1', { disabled_actions: [{ action: 'cover_by_coassignee', reason: 'No co-assignee has room' }], suggested: { action: 'unassign' } })]);
    render(<ResolveTasksDrawer entry={entry} mode="approve" onClose={vi.fn()} />);

    expect(radio('Cover by co-assignee', 'Task t1')).toBeDisabled();
    expect(screen.getByText('No co-assignee has room')).toBeInTheDocument();
  });

  it('warns when redistributing does not fit, and when the only assignee is removed', () => {
    respond([
      task('t1', { suggested: { action: 'redistribute' }, redistribute: { available: true, fits: false, per_day: [] } }),
      task('t2', { assignee_ids: ['a'], suggested: { action: 'unassign' } }),
    ]);
    render(<ResolveTasksDrawer entry={entry} mode="approve" onClose={vi.fn()} />);

    expect(screen.getByText('They will be over capacity on some days.')).toBeInTheDocument();
    expect(screen.getByText('Nobody will be assigned to this task.')).toBeInTheDocument();
  });

  it('reassign starts on the first free member and warns when they lack time', async () => {
    respond([task('t1', { suggested: { action: 'cover_by_coassignee' } })]);
    render(<ResolveTasksDrawer entry={entry} mode="approve" onClose={vi.fn()} />);

    await userEvent.click(radio('Reassign', 'Task t1'));
    expect(screen.getByText('This member does not have enough free time.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Confirm approval' }));
    expect(api.approve.mock.calls[0][0].resolutions).toEqual([{ task_id: 't1', action: 'reassign', to_member_id: 'f1' }]);
  });

  it('"Approve with no task changes" keeps every task and leaves locked ones out', async () => {
    respond([task('t1'), task('t2', { locked: true, existing_resolution: { action: 'reassign', to_member_id: 'f2' } })]);
    render(<ResolveTasksDrawer entry={entry} mode="approve" onClose={vi.fn()} />);

    await userEvent.click(screen.getByRole('button', { name: 'Approve with no task changes' }));
    expect(api.approve.mock.calls[0][0].resolutions).toEqual([{ task_id: 't1', action: 'keep' }]);
  });

  it('resolve mode saves choices without a note or the no-changes button', async () => {
    respond([task('t1', { existing_resolution: { action: 'redistribute', to_member_id: null } })]);
    render(<ResolveTasksDrawer entry={entry} mode="resolve" onClose={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Approve with no task changes' })).toBeNull();
    expect(radio('Redistribute over their other days', 'Task t1')).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Save choices' }));
    expect(api.resolve).toHaveBeenCalledWith({ id: 'l1', resolutions: [{ task_id: 't1', action: 'redistribute' }] });
  });

  it('on a 409 it refreshes the options and stays open', async () => {
    respond([task('t1')]);
    api.approve.mockReturnValue({ unwrap: () => Promise.reject({ status: 409, data: { message: 'Free time changed' } }) });
    const onClose = vi.fn();
    render(<ResolveTasksDrawer entry={entry} mode="approve" onClose={onClose} />);

    await userEvent.click(screen.getByRole('button', { name: 'Confirm approval' }));
    await waitFor(() => expect(api.refetch).toHaveBeenCalled());
    expect(onClose).not.toHaveBeenCalled();
  });
});
