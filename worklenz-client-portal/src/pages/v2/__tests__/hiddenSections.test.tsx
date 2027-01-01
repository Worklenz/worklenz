import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clientPortalV2Api } from '@/store/api-v2';
import { setScenario } from '@/test/fakeApi/scenario';
import { renderPortal } from '@/test/renderPortal';
import { ProjectCard } from '@/features/dashboard/widgets';
import ApprovalsPage from '../ApprovalsPage';
import DashboardPage from '../DashboardPage';
import ProjectsPage from '../ProjectsPage';
import ProjectWorkspacePage from '../ProjectWorkspacePage';

const ALL = ['progress', 'tasks', 'files'];
const project = (tab: string, hiddenSections: string[]) =>
  renderPortal(<ProjectWorkspacePage />, { path: '/projects/:projectId/:tab?', route: `/projects/p1/${tab}`, scenario: { hiddenSections } });
const approval = (id: string, hiddenSections: string[]) =>
  renderPortal(<ApprovalsPage />, { path: '/approvals/:id', route: `/approvals/${id}`, scenario: { hiddenSections } });
const tabNames = (root: HTMLElement = document.body) => within(root).getAllByRole('tab').map(tab => tab.textContent);

describe('parts of a project the client does not get', () => {
  it('have no tab, no quick link and no progress', async () => {
    project('overview', ALL);
    await waitFor(() => expect(tabNames()).toEqual(['Overview', 'Discussions']));
    expect(screen.queryByText('Milestones')).not.toBeInTheDocument();
    expect(screen.queryByText('Progress')).not.toBeInTheDocument();
    expect(screen.queryByText('Current phase')).not.toBeInTheDocument();
    expect(screen.getByText('Expected completion')).toBeInTheDocument();
  });

  it.each([['milestones', 'progress'], ['tasks', 'tasks'], ['files', 'files']])('open Overview for a link to the %s tab', async (tab, section) => {
    project(tab, [section]);
    await waitFor(() => expect(screen.getByRole('tab', { selected: true })).toHaveTextContent('Overview'));
    expect(await screen.findByText('Latest update')).toBeInTheDocument();
    expect(tabNames()).toHaveLength(4);
  });

  it('are gone from the projects table and its dialog, and attachments cannot be added there', async () => {
    renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects?project=p1&tab=files', scenario: { hiddenSections: ALL } });
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(tabNames(dialog)).toEqual(['Overview', 'Discussions', 'Members']));
    expect(within(dialog).getByText('Latest update')).toBeInTheDocument();
    cleanup();

    renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects', scenario: { hiddenSections: ALL } });
    await userEvent.click(await screen.findByRole('button', { name: /Actions for Brandbase Website Relaunch/ }));
    expect((await screen.findByText('Add attachment')).closest('li')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('Phase')).not.toBeInTheDocument();
    expect(screen.queryByText('Progress')).not.toBeInTheDocument();
  });

  it('are gone from Home', async () => {
    renderPortal(<DashboardPage />, { scenario: { hiddenSections: ALL } });
    expect(await screen.findByText('Your projects')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Upcoming milestones')).not.toBeInTheDocument());
    for (const text of ['Next milestone', 'Current phase']) expect(screen.queryByText(text)).not.toBeInTheDocument();
    expect(screen.queryAllByRole('progressbar')).toHaveLength(0);
    expect(screen.getAllByText('Expected completion').length).toBeGreaterThan(0);
  });

  it('do not leave a phase filter behind that empties the list', async () => {
    const { store } = renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects' });
    await screen.findByText('Brandbase Q3 Content Refresh');
    await userEvent.click(screen.getByRole('button', { name: /Filter$/ }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Development' }));
    await waitFor(() => expect(screen.queryByText('Brandbase Q3 Content Refresh')).not.toBeInTheDocument());

    setScenario({ hiddenSections: ['progress'] });
    act(() => void store.dispatch(clientPortalV2Api.util.invalidateTags(['V2Me', 'V2Projects'])));
    expect(await screen.findByText('Brandbase Q3 Content Refresh')).toBeInTheDocument();
  });

  it('are not counted on a project card', async () => {
    const show = (hiddenSections: string[]) => {
      const shown = { id: 'p1', name: 'Site', status: 'on_track', progress: null, shared_counts: { milestones: 2, tasks: 3, files: 4 } };
      return renderPortal(<ProjectCard project={shown as never} fields={['sharedCounts']} onOpen={vi.fn()} />, { scenario: { hiddenSections } });
    };
    show([]);
    expect(await screen.findByText('2 / 3 / 4')).toBeInTheDocument();
    cleanup();
    show(['progress', 'tasks']);
    expect(await screen.findByText('Files')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.queryByText('Tasks')).not.toBeInTheDocument();
  });

  it('do not stop somebody opening the file they were asked to approve', async () => {
    const tab = { location: { replace: vi.fn() }, close: vi.fn(), opener: null };
    approval('ap123', ['files']);
    const open = vi.mocked(window.open).mockReturnValue(tab as unknown as Window);
    // The role, and with it what the client gets, is loaded once Approve can be used.
    await waitFor(() => expect(screen.getByRole('button', { name: /Approve$/ })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Open file' }));
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalled());
  });

  it('leave an approval of a milestone without a link to it', async () => {
    approval('ap121', ['progress']);
    expect(await screen.findByText('Editorial calendar approved')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open milestone' })).not.toBeInTheDocument());
    expect(screen.queryByText('No longer shared')).not.toBeInTheDocument();
  });
});
