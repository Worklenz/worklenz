import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? '').replace(/{{(\w+)}}/g, (_match, name: string) =>
        String(options?.[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  dispatch: vi.fn(),
  overview: {} as Record<string, unknown>,
  board: {} as Record<string, unknown>,
  deactivate: vi.fn(),
  deleteOrganization: vi.fn(),
  setOwner: vi.fn(),
  linkProject: vi.fn(),
  messageSuccess: vi.fn(),
  messageError: vi.fn(),
}));

const trigger =
  (fn: (...args: unknown[]) => unknown) =>
  (...args: unknown[]) => {
    const promise = Promise.resolve().then(() => fn(...args));
    return Object.assign(promise, { unwrap: () => promise });
  };

vi.mock('react-router-dom', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => state.navigate,
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => state.dispatch }));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));
vi.mock('@/features/clients-portal/clients/clients-slice', () => ({
  openAddCompanyUserDrawer: (payload: unknown) => ({ type: 'openAddCompanyUserDrawer', payload }),
  toggleClientDetailsDrawer: (payload: unknown) => ({ type: 'toggleClientDetailsDrawer', payload }),
}));
vi.mock('@/components/client-portal/ClientDetailsDrawer', () => ({ default: () => null }));
vi.mock('@/components/projects/create-project-modal/create-project-modal', () => ({
  CreateProjectModal: ({ onProjectCreated }: { onProjectCreated: (id: string) => void }) => (
    <button onClick={() => onProjectCreated('project-9')}>finish creating</button>
  ),
}));
vi.mock('../../discussions/MessageClientModal', () => ({
  MessageClientModal: () => <div>message dialog</div>,
}));
vi.mock('../../share/ShareClientDialog', () => ({
  ShareClientDialog: () => <div>share dialog</div>,
}));

// Each tab has its own data; the page is about the frame around them.
vi.mock('./OverviewTab', () => ({ OverviewTab: () => <div>overview content</div> }));
vi.mock('./ProjectsTab', () => ({ ProjectsTab: () => <div>projects content</div> }));
vi.mock('./ApprovalsTab', () => ({ ApprovalsTab: () => <div>approvals content</div> }));
vi.mock('./ChangeRequestsTab', () => ({
  ChangeRequestsTab: () => <div>change requests content</div>,
}));
vi.mock('./QuotesInvoicesTab', () => ({ QuotesInvoicesTab: () => <div>quotes content</div> }));
vi.mock('./PeopleTab', () => ({ PeopleTab: () => <div>people content</div> }));
vi.mock('./ActivityTab', () => ({ ActivityTab: () => <div>activity content</div> }));

vi.mock('@/api/client-portal/portal-board-api', () => ({
  useGetClientBoardRowQuery: () => state.board,
  useSetAccountOwnerMutation: () => [trigger(state.setOwner), { isLoading: false }],
}));
vi.mock('@/api/client-portal/portal-projects-api', () => ({
  useGetPortalProjectsQuery: () => ({
    currentData: { body: { items: [{ id: 'project-1', active_client_users: 1 }] } },
  }),
  useLinkProjectToClientMutation: () => [trigger(state.linkProject)],
}));
vi.mock('@/api/client-portal/portal-workflow-api', () => ({
  useGetPreviewUsersQuery: () => ({
    data: { body: { users: [{ id: 'u-1', organization_id: 'org-1' }] } },
  }),
}));
vi.mock('./ClientSectionsPanel', () => ({ ClientSectionsPanel: () => null }));
vi.mock('@/api/client-portal/portal-access-api', () => ({
  useGetOrganizationOverviewQuery: () => state.overview,
  useGetPortalStaffQuery: () => ({
    data: { body: [{ id: 'tm-2', name: 'Sam Rivera' }] },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useDeactivatePortalOrganizationMutation: () => [trigger(state.deactivate), { isLoading: false }],
  useReactivatePortalOrganizationMutation: () => [trigger(vi.fn()), { isLoading: false }],
  useDeletePortalOrganizationMutation: () => [
    trigger(state.deleteOrganization),
    { isLoading: false },
  ],
  useRestorePortalOrganizationMutation: () => [trigger(vi.fn()), { isLoading: false }],
  useGetOrganizationDeletePreviewQuery: (_id: string, options?: { skip?: boolean }) => ({
    data: options?.skip
      ? undefined
      : {
          body: {
            organization_id: 'org-1',
            name: 'Northwind',
            status: 'active',
            active_users: 2,
            invited_users: 0,
            total_users: 2,
            portal_projects: 1,
            open_invoices: [],
            pending_approvals: [],
            open_change_requests: [],
            retention_days: 30,
          },
        },
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<typeof import('@/shared/antd-imports')>();
  return {
    ...actual,
    message: {
      success: state.messageSuccess,
      error: state.messageError,
      warning: vi.fn(),
      info: vi.fn(),
    },
  };
});

import { PortalAdminContext } from '@/components/client-portal/v2/portal-staff-access';
import ClientHubPage from './ClientHubPage';
import {
  CLIENTS_PATH,
  clientWorkspacePath,
  parseWorkspaceTab,
} from '../workspace/workspace-helpers';

const overviewOf = (status = 'active', activeUsers = 2) => ({
  currentData: {
    body: {
      organization: {
        id: 'org-1',
        name: 'Northwind',
        status,
        portal_access: 'active',
        color: '#123456',
        primary_contact_name: 'Alex Doe',
        primary_contact_email: 'alex@example.com',
        phone: null,
        active_users: activeUsers,
        invited_users: 0,
        deactivated_users: 0,
        total_users: 2,
        portal_projects: 1,
      },
      stats: { portal_projects: 1, awaiting_client_action: 0, open_change_requests: 0 },
      needs_attention: [],
    },
  },
  isLoading: false,
  isFetching: false,
  isError: false,
  refetch: vi.fn(),
});

const renderPage = (url = '/clients/org-1', isAdmin = true) =>
  render(
    <PortalAdminContext.Provider value={isAdmin}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/clients/:id" element={<ClientHubPage />} />
        </Routes>
      </MemoryRouter>
    </PortalAdminContext.Provider>
  );

const openMenu = async (name: string | RegExp, item: string) => {
  await userEvent.click(screen.getByRole('button', { name }));
  await userEvent.click(await screen.findByText(item));
};

beforeEach(() => {
  vi.clearAllMocks();
  state.overview = overviewOf();
  state.board = {
    currentData: { body: { account_owner: null, primary_contact: null } },
    isError: false,
    refetch: vi.fn(),
  };
  state.deleteOrganization.mockResolvedValue({
    body: {
      organization_id: 'org-1',
      deleted_at: '2026-10-01T00:00:00.000Z',
      purge_on: '2026-10-31T00:00:00.000Z',
    },
  });
});

describe('client hub tabs', () => {
  it('translates the old ?tab= values and ignores unknown ones', () => {
    expect(parseWorkspaceTab('users')).toBe('people');
    expect(parseWorkspaceTab('billing')).toBe('quotes');
    expect(parseWorkspaceTab('change-requests')).toBe('change-requests');
    expect(parseWorkspaceTab('tickets')).toBe('overview');
    expect(parseWorkspaceTab(null)).toBe('overview');
    expect(clientWorkspacePath('a', 'users')).toBe(`${CLIENTS_PATH}/a?tab=people`);
    expect(clientWorkspacePath('a')).toBe(`${CLIENTS_PATH}/a`);
  });

  it('lists the seven tabs and no Tickets tab', () => {
    renderPage();
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
      'Overview',
      'Projects',
      'Approvals',
      'Change requests',
      'Quotes and invoices',
      'People',
      'Activity',
    ]);
  });

  it.each([
    ['users', 'people content'],
    ['billing', 'quotes content'],
    ['activity', 'activity content'],
  ])('opens ?tab=%s', (tab, content) => {
    renderPage(`/clients/org-1?tab=${tab}`);
    expect(screen.getByText(content)).toBeInTheDocument();
  });

  it('switches tab on click', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('tab', { name: 'Projects' }));
    expect(screen.getByText('projects content')).toBeInTheDocument();
  });
});

describe('client hub states', () => {
  const failed = (status: number) => ({
    isLoading: false,
    isFetching: false,
    isError: true,
    error: { status },
    refetch: vi.fn(),
  });

  it('says when the client does not exist', () => {
    state.overview = failed(404);
    renderPage();
    expect(screen.getByText('Client not found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('drops the last result once the client is deleted from the edit drawer', () => {
    state.overview = { ...overviewOf(), ...failed(404) };
    renderPage();
    expect(screen.getByText('Client not found')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Client actions' })).not.toBeInTheDocument();
  });

  it('offers a retry when loading fails', async () => {
    const query = failed(500);
    state.overview = query;
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(query.refetch).toHaveBeenCalled();
  });
});

describe('client hub header', () => {
  it('shows the name, contact and a way back to Clients', () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'Northwind' })).toBeInTheDocument();
    expect(screen.getByText('Primary contact: Alex Doe')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Clients' })).toHaveAttribute('href', CLIENTS_PATH);
  });

  it('assigns an account owner', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('combobox', { name: 'Account owner' }));
    await userEvent.click(await screen.findByTitle('Sam Rivera'));
    await waitFor(() =>
      expect(state.setOwner).toHaveBeenCalledWith({
        organizationId: 'org-1',
        team_member_id: 'tm-2',
      })
    );
  });

  it('keeps a deactivated account owner and marks them inactive', () => {
    state.board = {
      ...state.board,
      currentData: {
        body: {
          account_owner: { team_member_id: 'tm-9', name: 'Kai Doe', avatar_url: null, is_active: false },
          primary_contact: null,
        },
      },
    };
    renderPage();
    expect(screen.getByText('Kai Doe (inactive)')).toBeInTheDocument();
  });

  it('opens a message to the client', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /Message/ }));
    expect(screen.getByText('message dialog')).toBeInTheDocument();
  });

  it('opens the share dialog from the header', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /Share/ }));
    expect(screen.getByText('share dialog')).toBeInTheDocument();
  });

  it('cannot message a client where nobody can sign in', () => {
    state.overview = overviewOf('active', 0);
    renderPage();
    expect(screen.getByRole('button', { name: /Message/ })).toBeDisabled();
  });

  it('previews the portal as this client, never another one', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /Preview as client/ }));
    expect(state.navigate).toHaveBeenCalledWith(
      '/worklenz/client-portal/preview?client=org-1'
    );
  });
});

describe('"New" menu', () => {
  it('offers only what staff can create', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /New$/ }));
    expect(await screen.findByText('Approval request')).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem')).toHaveLength(5);
    expect(screen.queryByText('Change request')).not.toBeInTheDocument();
  });

  it.each([
    ['Quote', '/worklenz/client-portal/quotes/create?clientId=org-1'],
    ['Invoice', '/worklenz/client-portal/invoices/create?clientId=org-1'],
    ['Approval request', '/worklenz/client-portal/approvals/new?organization_id=org-1'],
  ])('starts a %s with the client preselected', async (item, path) => {
    renderPage();
    await openMenu(/New$/, item);
    expect(state.navigate).toHaveBeenCalledWith(path);
  });

  it('invites a person to this client', async () => {
    renderPage();
    await openMenu(/New$/, 'Person');
    expect(state.dispatch).toHaveBeenCalledWith({
      type: 'openAddCompanyUserDrawer',
      payload: { id: 'org-1', name: 'Northwind' },
    });
  });

  it('links a newly created project to the client', async () => {
    renderPage();
    await openMenu(/New$/, 'Project');
    await userEvent.click(screen.getByRole('button', { name: 'finish creating' }));
    await waitFor(() =>
      expect(state.linkProject).toHaveBeenCalledWith({
        projectId: 'project-9',
        organizationId: 'org-1',
      })
    );
    expect(await screen.findByText('projects content')).toBeInTheDocument();
  });
});

describe('"Client actions" menu', () => {
  it('edits the client', async () => {
    renderPage();
    await openMenu('Client actions', 'Edit client');
    expect(state.dispatch).toHaveBeenCalledWith({
      type: 'toggleClientDetailsDrawer',
      payload: 'org-1',
    });
  });

  it('offers Reactivate instead of Deactivate for a deactivated client', async () => {
    state.overview = overviewOf('inactive');
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Client actions' }));
    expect(await screen.findByText('Reactivate client')).toBeInTheDocument();
    expect(screen.queryByText('Deactivate client')).not.toBeInTheDocument();
  });

  it('confirms a deactivation before calling the API', async () => {
    renderPage();
    await openMenu('Client actions', 'Deactivate client');
    expect(await screen.findByText('Deactivate Northwind?')).toBeInTheDocument();
    expect(state.deactivate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate client' }));
    await waitFor(() => expect(state.deactivate).toHaveBeenCalledWith('org-1'));
    expect(state.navigate).not.toHaveBeenCalled();
  });

  it('leaves for the Clients list once the client is deleted', async () => {
    renderPage();
    await openMenu('Client actions', 'Delete client');
    expect(await screen.findByText('Delete Northwind?')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete client' }));
    await waitFor(() =>
      expect(state.navigate).toHaveBeenCalledWith(CLIENTS_PATH, { replace: true })
    );
  });
});

describe('client hub for the account owner', () => {
  it('has no quotes and invoices tab, and an old link to it opens Overview', () => {
    renderPage('/clients/org-1?tab=billing', false);
    expect(screen.queryByRole('tab', { name: 'Quotes and invoices' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('tab')).toHaveLength(6);
    expect(screen.getByText('overview content')).toBeInTheDocument();
  });

  it('shows the owner as text and leaves out client administration', () => {
    state.board = {
      ...state.board,
      currentData: {
        body: {
          account_owner: { team_member_id: 'tm-2', name: 'Sam Rivera', avatar_url: null, is_active: true },
          primary_contact: null,
        },
      },
    };
    renderPage(undefined, false);
    expect(screen.getByText('Sam Rivera')).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Account owner' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Client actions' })).not.toBeInTheDocument();
  });

  it('can start an approval or invite a person, but no project, quote or invoice', async () => {
    renderPage(undefined, false);
    await userEvent.click(screen.getByRole('button', { name: /New/ }));
    expect(await screen.findByText('Approval request')).toBeInTheDocument();
    expect(screen.getByText('Person')).toBeInTheDocument();
    for (const item of ['Project', 'Quote', 'Invoice']) {
      expect(screen.queryByText(item)).not.toBeInTheDocument();
    }
  });
});
