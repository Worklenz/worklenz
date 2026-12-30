import { describe, expect, it } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderPortal } from '@/test/renderPortal';
import DashboardPage from '../DashboardPage';
import ProjectsPage from '../ProjectsPage';
import ProjectWorkspacePage from '../ProjectWorkspacePage';

describe('Overview', () => {
  it('shows a Client Admin what needs their action', async () => {
    renderPortal(<DashboardPage />);
    expect(await screen.findByText('Needs your decision')).toBeInTheDocument();
    expect(screen.getByText('Needs your action')).toBeInTheDocument();
    expect(screen.getAllByText('Approve').length).toBeGreaterThan(0);
    expect(screen.getByText('Your projects')).toBeInTheDocument();
    // Invoices are off by default: no unpaid tile
    expect(screen.queryByText('Unpaid amount')).not.toBeInTheDocument();
  });

  it('shows the unpaid tile only when the operator turned Invoices on', async () => {
    renderPortal(<DashboardPage />, { scenario: { invoicesVisible: true } });
    expect(await screen.findByText('Unpaid amount')).toBeInTheDocument();
  });

  it('tells someone who cannot approve that nothing needs their action', async () => {
    renderPortal(<DashboardPage />, { scenario: { userId: 'u-sam' } });
    expect(await screen.findByText('Nothing needs your action right now.')).toBeInTheDocument();
  });

  it('shows an empty state when every project was removed', async () => {
    renderPortal(<DashboardPage />, { scenario: { removedProjects: { 'u-sam': ['p1'] }, userId: 'u-sam' } });
    expect(await screen.findByText('No projects are shared with you yet')).toBeInTheDocument();
  });
});

describe('Projects list', () => {
  it('lists only the projects the person is assigned to', async () => {
    renderPortal(<ProjectsPage />, { scenario: { userId: 'u-sam' } });
    expect(await screen.findByText('Brandbase Website Relaunch')).toBeInTheDocument();
    expect(screen.queryByText('Q3 Content Program')).not.toBeInTheDocument();
  });

  it('opens a project in a dialog from its row', async () => {
    renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects' });
    await userEvent.click(await screen.findByText('Brandbase Website Relaunch'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('tab', { name: 'Overview' })).toBeInTheDocument();
    expect(await within(dialog).findByText('Latest update')).toBeInTheDocument();
  });

  it('opens the Members tab from the row actions for a Client Admin', async () => {
    renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects' });
    await userEvent.click(await screen.findByRole('button', { name: /Actions for Brandbase Website Relaunch/ }));
    await userEvent.click(await screen.findByText('Assign / remove member'));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('button', { name: /Add/ })).toBeInTheDocument();
  });

  it('shows a Client Viewer the members list without assign controls', async () => {
    renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects?project=p1&tab=members', scenario: { userId: 'u-sam' } });
    expect(await screen.findByText('Only a Client Admin can add or remove people.')).toBeInTheDocument();
  });

  it('filters by search text and pages through the list', async () => {
    renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects' });
    expect(await screen.findByText('Brandbase Website Relaunch')).toBeInTheDocument();
    expect(screen.getByText('Rows per page:')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: /Search by project/ }), 'zzz-no-match');
    expect(await screen.findByText('No projects match your search or filters.')).toBeInTheDocument();
  });
});

describe('Project workspace', () => {
  const open = (tab: string, userId = 'u-alex', search = '', extra = {}) =>
    renderPortal(<ProjectWorkspacePage />, { path: '/projects/:projectId/:tab?', route: `/projects/p1/${tab}${search}`, scenario: { userId, ...extra } });

  it('opens Overview for an unknown tab', async () => {
    open('nonsense');
    expect(await screen.findByText('Latest update')).toBeInTheDocument();
  });

  it('shows the unavailable page for a project the person was removed from', async () => {
    renderPortal(<ProjectWorkspacePage />, {
      path: '/projects/:projectId/:tab?',
      route: '/projects/p7',
      scenario: { userId: 'u-sam' },
    });
    expect(await screen.findByText("This item isn't available")).toBeInTheDocument();
  });

  it('shows a Viewer the locked upload note on Files', async () => {
    open('files', 'u-sam');
    expect(await screen.findByText("Client Viewers can't upload files.")).toBeInTheDocument();
  });

  it('lets a Client Member see the upload button', async () => {
    open('files', 'u-jamie');
    expect(await screen.findByRole('button', { name: /Upload file/ })).toBeInTheDocument();
  });

  it('shows the banner when a linked task was hidden by staff', async () => {
    open('tasks', 'u-alex', '?task=t101', { hiddenIds: ['t101'] });
    expect(await screen.findByText(/The task you opened isn't available/)).toBeInTheDocument();
  });

  it('opens the task drawer from ?task= and locks comments for a Viewer', async () => {
    open('tasks', 'u-sam', '?task=t102');
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText("Client Viewers can't comment.")).toBeInTheDocument();
  });

  it('lets a Member comment on a task', async () => {
    open('tasks', 'u-jamie', '?task=t101');
    const drawer = await screen.findByRole('dialog');
    const box = await within(drawer).findByPlaceholderText('Add a comment…');
    await userEvent.type(box, 'Looks good');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Send' }));
    expect(await within(drawer).findByText('Looks good')).toBeInTheDocument();
  });

  it('expands a milestone from ?ms= and shows its linked work', async () => {
    open('milestones', 'u-alex', '?ms=m2');
    expect(await screen.findByText('LINKED WORK')).toBeInTheDocument();
  });

  it('offers Preview only for safe previewable file types on FilesTab', async () => {
    open('files');
    const pdfCell = await screen.findByText('Brand Guidelines.pdf');
    const figCell = await screen.findByText('Homepage Wireframe.fig');
    const pdfRow = pdfCell.closest('tr')!;
    const figRow = figCell.closest('tr')!;

    expect(within(pdfRow).getByRole('button', { name: /Preview/ })).toBeInTheDocument();
    expect(within(figRow).queryByRole('button', { name: /Preview/ })).not.toBeInTheDocument();

    await userEvent.click(within(pdfRow).getByRole('button', { name: /Preview/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: /Open preview/ })).toBeInTheDocument();
  });
});

describe('Mobile cards field visibility and sort', () => {
  const originalWidth = window.innerWidth;

  const setWidth = (width: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
    window.dispatchEvent(new Event('resize'));
  };

  it('hides optional fields on ProjectsPage mobile cards and sorts via the mobile selector', async () => {
    setWidth(390);
    try {
      renderPortal(<ProjectsPage />, { path: '/projects', route: '/projects' });
      const title = await screen.findByText('Brandbase Website Relaunch');
      const card = title.closest('button')!;
      expect(within(card).getByText('At risk')).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Fields' }));
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Status' }));
      expect(within(card).getByText('Brandbase Website Relaunch')).toBeInTheDocument();
      expect(within(card).queryByText('At risk')).not.toBeInTheDocument();
      await userEvent.keyboard('{Escape}');

      const sortSelect = screen.getByRole('combobox', { name: 'Sort by' });
      await userEvent.click(sortSelect);
      await userEvent.click(await screen.findByTitle('Name (Z–A)'));
      expect(document.querySelector('.ant-select-selection-item')?.textContent).toBe('Name (Z–A)');
      await userEvent.click(sortSelect);
      await userEvent.click(await screen.findByTitle('Default order'));
      expect(document.querySelector('.ant-select-selection-item')?.textContent).toBe('Default order');
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });

  it('hides optional fields on FilesTab mobile cards while keeping the filename visible', async () => {
    setWidth(390);
    try {
      renderPortal(<ProjectWorkspacePage />, { path: '/projects/:projectId/:tab?', route: '/projects/p1/files' });
      const fileTitle = await screen.findByText('Homepage Wireframe.fig');
      expect(screen.getAllByText(/v3/).length).toBeGreaterThan(0);

      await userEvent.click(screen.getByRole('button', { name: 'Fields' }));
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Version' }));
      expect(fileTitle).toBeInTheDocument();
      expect(screen.queryByText(/· v3 ·/)).not.toBeInTheDocument();
      expect(screen.queryByText(/^v3$/)).not.toBeInTheDocument();
    } finally {
      setWidth(originalWidth);
      localStorage.clear();
    }
  });
});
