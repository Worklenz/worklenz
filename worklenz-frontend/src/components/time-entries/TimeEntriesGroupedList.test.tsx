import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { IGroupedTimeEntry, ITimeEntriesGroup } from '@/api/tasks/task-time-logs.api.service';
import { TimeEntriesGroupedList } from './TimeEntriesGroupedList';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  fetchTask: vi.fn((payload: unknown) => ({ type: 'fetchTask', payload })),
  setNavigationContext: vi.fn((payload: unknown) => ({ type: 'setNavigationContext', payload })),
  setSelectedTaskId: vi.fn((payload: unknown) => ({ type: 'setSelectedTaskId', payload })),
  setShowTaskDrawer: vi.fn((payload: unknown) => ({ type: 'setShowTaskDrawer', payload })),
  setProjectId: vi.fn((payload: unknown) => ({ type: 'setProjectId', payload })),
  fetchPhasesByProjectId: vi.fn((payload: unknown) => ({
    type: 'fetchPhasesByProjectId',
    payload,
  })),
  updateTask: vi.fn((payload: unknown) => ({ type: 'updateTask', payload })),
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: vi.fn() },
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => mocks.dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ themeReducer: { mode: 'light' } }),
}));
vi.mock('@/features/task-drawer/task-drawer.slice', () => ({
  fetchTask: mocks.fetchTask,
  setNavigationContext: mocks.setNavigationContext,
  setSelectedTaskId: mocks.setSelectedTaskId,
  setShowTaskDrawer: mocks.setShowTaskDrawer,
}));
vi.mock('@/features/project/project.slice', () => ({ setProjectId: mocks.setProjectId }));
vi.mock('@/features/projects/singleProject/phase/phases.slice', () => ({
  fetchPhasesByProjectId: mocks.fetchPhasesByProjectId,
}));
vi.mock('@/features/task-management/task-management.slice', () => ({
  updateTask: mocks.updateTask,
}));
vi.mock('@/api/tasks/task-time-logs.api.service', () => ({
  taskTimeLogsApiService: { deleteEntry: vi.fn() },
}));
vi.mock('@/components/AvatarGroup', () => ({ default: () => null }));
vi.mock('@/components/TablePagination', () => ({ default: () => null }));
vi.mock('./EditTimeEntryModal', () => ({ EditTimeEntryModal: () => null }));
vi.mock('./useCanEditTimeEntry', () => ({ useCanEditTimeEntry: () => () => false }));

const makeEntry = (id: string, taskId: string, taskName: string): IGroupedTimeEntry => ({
  id,
  task_id: taskId,
  task_name: taskName,
  project_id: 'project-1',
  project_name: 'Project One',
  time_spent: 1800,
  created_at: '2026-09-24T04:26:00.000Z',
  user_id: 'user-1',
  user_name: 'Member One',
});

const group: ITimeEntriesGroup = {
  group_key: 'project-1',
  group_label: 'Project One',
  subtotal: 3600,
  entry_count: 2,
  project_count: 1,
  member_count: 1,
  task_count: 2,
  billable_entry_count: 0,
  billable_task_count: 0,
  billable_time: 0,
  non_billable_entry_count: 2,
  non_billable_task_count: 2,
  non_billable_time: 3600,
  entries: [makeEntry('entry-1', 'task-1', 'Task A'), makeEntry('entry-2', 'task-2', 'Task B')],
};
const otherProjectGroup: ITimeEntriesGroup = {
  ...group,
  group_key: 'project-2',
  group_label: 'Project Two',
  entries: [
    {
      ...makeEntry('entry-3', 'task-3', 'Task C'),
      project_id: 'project-2',
      project_name: 'Project Two',
    },
  ],
};

describe('TimeEntriesGroupedList task drawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('opens the selected task and supplies grouped task navigation context', async () => {
    const user = userEvent.setup();
    render(
      <TimeEntriesGroupedList
        groups={[group, otherProjectGroup]}
        groupBy="project"
        scope="all"
        loading={false}
        total={1}
        page={1}
        pageSize={20}
        onPageChange={vi.fn()}
        onEntryChange={vi.fn()}
      />
    );

    await user.click(screen.getByText('Project One'));
    await user.click(screen.getByRole('button', { name: 'Task B — Open task details' }));

    expect(mocks.updateTask).toHaveBeenCalledWith({
      id: 'task-2',
      title: 'Task B',
      projectId: 'project-1',
    });
    expect(mocks.setNavigationContext).toHaveBeenCalledWith({
      taskIds: ['task-1', 'task-2'],
      currentIndex: 1,
      sourceView: 'home',
      projectId: 'project-1',
    });
    expect(mocks.fetchTask).toHaveBeenCalledWith({ taskId: 'task-2', projectId: 'project-1' });
    expect(mocks.setSelectedTaskId).toHaveBeenCalledWith('task-2');
    expect(mocks.setProjectId).toHaveBeenCalledWith('project-1');
    expect(mocks.setShowTaskDrawer).toHaveBeenCalledWith(true);

    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.updateTask.mock.results[0]?.value);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.setNavigationContext.mock.results[0]?.value);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.fetchPhasesByProjectId.mock.results[0]?.value);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.setSelectedTaskId.mock.results[0]?.value);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.fetchTask.mock.results[0]?.value);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.setProjectId.mock.results[0]?.value);
    expect(mocks.dispatch).toHaveBeenCalledWith(mocks.setShowTaskDrawer.mock.results[0]?.value);
  });
});
