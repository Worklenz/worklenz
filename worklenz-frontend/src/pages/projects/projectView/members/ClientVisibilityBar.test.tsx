import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? options?.item ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

const state = vi.hoisted(() => ({
  dispatch: vi.fn(),
  setPortal: vi.fn(),
  updateTask: vi.fn(),
  updateMilestone: vi.fn(),
  updateFile: vi.fn(),
  project: undefined as unknown,
  milestones: [] as unknown[],
  error: vi.fn(),
}));

vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => state.dispatch }));
vi.mock('@/features/project/project.slice', () => ({ clientSharingChanged: (payload: unknown) => payload }));

vi.mock('@/api/client-portal/portal-projects-api', () => {
  const result = (body: unknown) => ({ data: { body }, isLoading: false, isError: false, refetch: vi.fn() });
  const mutation = (fn: (arg: unknown) => unknown) => () => [
    (arg: unknown) => ({ unwrap: async () => fn(arg) }),
    { isLoading: false },
  ];
  return {
    useGetPortalProjectQuery: () => result(state.project),
    useSetPortalProjectPortalMutation: mutation(arg => state.setPortal(arg)),
    useGetProjectTasksQuery: () =>
      result({ items: [{ id: 't1', key: 'WEB-1', title: 'Launch &amp; test', due_date: null, visibility: 'internal' }], total: 1 }),
    useUpdatePortalTaskMutation: mutation(arg => state.updateTask(arg)),
    useGetProjectMilestonesQuery: () => result(state.milestones),
    useUpdateMilestoneMutation: mutation(arg => state.updateMilestone(arg)),
    useGetProjectFilesQuery: () =>
      result(
        Array.from({ length: 11 }, (_value, index) => ({
          id: `f${index + 1}`, name: `file-${index + 1}.pdf`, size_label: '1 KB', uploaded_by: 'Sam', uploaded_at: null, visibility: 'client',
        }))
      ),
    useUpdatePortalFileMutation: mutation(arg => state.updateFile(arg)),
  };
});

vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return { ...actual, message: { success: vi.fn(), error: state.error } };
});

import { ClientVisibilityBar } from './ClientVisibilityBar';

const project = (portal_enabled: boolean) => ({ id: 'p1', name: 'Website', portal_enabled, active_client_users: 2 });
const openList = async (tab: string) => {
  render(<ClientVisibilityBar projectId="p1" />);
  await userEvent.click(screen.getByRole('button', { name: 'Choose what the client sees' }));
  await userEvent.click(await screen.findByRole('tab', { name: tab }));
};

beforeEach(() => {
  vi.clearAllMocks();
  state.project = project(false);
  state.milestones = [];
});

describe('ClientVisibilityBar', () => {
  it('shows a hidden project to the client and updates the open project', async () => {
    render(<ClientVisibilityBar projectId="p1" />);
    await userEvent.click(screen.getByText('View'));
    await waitFor(() => expect(state.setPortal).toHaveBeenCalledWith({ projectId: 'p1', enabled: true }));
    expect(state.dispatch).toHaveBeenCalledWith({ projectId: 'p1', portalEnabled: true });
  });

  it('says on its tab when the client does not get that part at all', async () => {
    state.project = { ...project(true), client_sections: { progress: true, tasks: true, files: false } };
    await openList('Files');
    expect(await screen.findByText(/This part is turned off for this client/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Tasks' }));
    expect(await screen.findByText('Launch & test')).toBeInTheDocument();
    expect(screen.queryByText(/This part is turned off for this client/)).not.toBeInTheDocument();
  });

  it('asks before hiding a visible project', async () => {
    state.project = project(true);
    render(<ClientVisibilityBar projectId="p1" />);
    await userEvent.click(screen.getByText('Hidden'));
    const dialog = await screen.findByRole('dialog');
    expect(state.setPortal).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hide project' }));
    await waitFor(() => expect(state.setPortal).toHaveBeenCalledWith({ projectId: 'p1', enabled: false }));
  });

  it('sends only the visibility of a task', async () => {
    await openList('Tasks');
    expect(screen.getByText(/hidden from the client\. What you choose/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name: 'Client visible: Launch & test' }));
    await waitFor(() =>
      expect(state.updateTask).toHaveBeenCalledWith({ projectId: 'p1', taskId: 't1', body: { visibility: 'client' } })
    );
    await waitFor(() => expect(state.dispatch).toHaveBeenCalledWith({ projectId: 'p1' }));
  });

  it('says so when a switch could not be saved', async () => {
    state.updateTask.mockRejectedValue(new Error('offline'));
    await openList('Tasks');
    await userEvent.click(screen.getByRole('switch', { name: /Launch/ }));
    await waitFor(() => expect(state.error).toHaveBeenCalled());
    expect(state.dispatch).not.toHaveBeenCalled();
  });

  it('has a switch for a milestone, but not for a project phase', async () => {
    state.milestones = [
      { id: 'm1', name: 'Kickoff', target_date: null, visibility: 'client', read_only: false },
      { id: 'm2', name: 'Design', target_date: null, visibility: 'client', read_only: true },
    ];
    await openList('Milestones');
    expect(screen.queryByRole('switch', { name: /Design/ })).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: /Kickoff/ }));
    await waitFor(() =>
      expect(state.updateMilestone).toHaveBeenCalledWith({ projectId: 'p1', milestoneId: 'm1', body: { visibility: 'internal' } })
    );
  });

  it('pages the files', async () => {
    await openList('Files');
    expect(screen.getByText('file-10.pdf')).toBeInTheDocument();
    expect(screen.queryByText('file-11.pdf')).toBeNull();
    await userEvent.click(screen.getByRole('switch', { name: 'Client visible: file-1.pdf' }));
    await waitFor(() =>
      expect(state.updateFile).toHaveBeenCalledWith({ projectId: 'p1', fileId: 'f1', body: { visibility: 'internal' } })
    );
  });
});
