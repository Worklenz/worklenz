import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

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
  setPortal: vi.fn(),
  inbox: {} as Record<string, unknown>,
}));

vi.mock('@/api/client-portal/portal-projects-api', () => ({
  useSetPortalProjectPortalMutation: () => [
    (args: unknown) => {
      state.setPortal(args);
      return { unwrap: () => Promise.resolve({}) };
    },
    { isLoading: false },
  ],
}));
vi.mock('@/api/client-portal/portal-board-api', () => ({
  useGetPortalInboxQuery: () => state.inbox,
}));

import { ProjectAccessControl } from './ProjectAccessControl';
import { inboxItemPath } from './hub-helpers';
import { WaitingPanel } from './WaitingPanel';
import { KeyFigures } from './KeyFigures';

const project = { id: 'p-1', name: 'Website', portal_enabled: true, active_client_users: 3 };

const inboxItem = (over: Record<string, unknown>) => ({
  id: 'x',
  type: 'approval',
  side: 'you',
  reason: 'changes_requested',
  title: 'Homepage draft',
  excerpt: null,
  ref: null,
  client_id: 'org-1',
  client_name: 'Northwind',
  project_id: null,
  project_name: null,
  updated_at: '2026-12-01T00:00:00.000Z',
  ...over,
});

beforeEach(() => vi.clearAllMocks());

describe('ProjectAccessControl', () => {
  it('asks before hiding a project', async () => {
    render(<ProjectAccessControl project={project} />);
    await userEvent.click(screen.getByText('Hidden'));

    expect(await screen.findByText('Hide Website from the client?')).toBeInTheDocument();
    expect(state.setPortal).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Hide project' }));
    await waitFor(() =>
      expect(state.setPortal).toHaveBeenCalledWith({ projectId: 'p-1', enabled: false })
    );
  });

  it('shows a hidden project at once', async () => {
    render(<ProjectAccessControl project={{ ...project, portal_enabled: false }} />);
    await userEvent.click(screen.getByText('View'));
    await waitFor(() =>
      expect(state.setPortal).toHaveBeenCalledWith({ projectId: 'p-1', enabled: true })
    );
  });
});

describe('WaitingPanel', () => {
  const renderPanel = () =>
    render(
      <MemoryRouter>
        <WaitingPanel organizationId="org-1" organizationName="Northwind" />
      </MemoryRouter>
    );

  it('splits items by who has to act and links to the filtered inbox', () => {
    state.inbox = {
      currentData: {
        body: {
          items: [
            inboxItem({ id: 'a-1' }),
            inboxItem({
              id: 'q-1',
              type: 'quote',
              side: 'client',
              reason: 'quote_sent',
              title: 'Phase two',
            }),
          ],
        },
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    };
    renderPanel();

    expect(screen.getByRole('region', { name: 'Waiting on you' })).toHaveTextContent(
      'Homepage draft'
    );
    expect(screen.getByRole('region', { name: 'Waiting on the client' })).toHaveTextContent(
      'Phase two'
    );
    expect(screen.getByRole('link', { name: /Phase two/ })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/quotes/q-1'
    );
    expect(screen.getAllByRole('link', { name: 'Open inbox' })[0]).toHaveAttribute(
      'href',
      '/worklenz/client-portal/inbox?client_id=org-1'
    );
  });

  it('opens the inbox on the quote for an account owner, filtered to its client', () => {
    expect(inboxItemPath({ id: 'q-1', type: 'quote', client_id: 'org-1' }, false)).toBe(
      '/worklenz/client-portal/inbox?client_id=org-1&item=quote:q-1'
    );
  });

  it('offers a retry when the inbox cannot be loaded', async () => {
    const refetch = vi.fn();
    state.inbox = { isLoading: false, isFetching: false, isError: true, refetch };
    renderPanel();
    await userEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]);
    expect(refetch).toHaveBeenCalled();
  });
});

describe('KeyFigures', () => {
  it('keeps currencies apart', () => {
    render(
      <KeyFigures
        boardQuery={{
          currentData: {
            done: true,
            title: '',
            message: '',
            body: {
              id: 'org-1',
              name: 'Northwind',
              portal_status: 'active',
              account_owner: null,
              primary_contact: null,
              last_activity: null,
              active_projects: 2,
              hours_this_month: 12.5,
              waiting_on_you: 0,
              outstanding: [
                { currency: 'USD', amount: 100 },
                { currency: 'EUR', amount: 50 },
              ],
              overdue_since: null,
              open_quotes: [],
              next_date: null,
              created_at: '2026-01-01',
            },
          },
          isError: false,
          refetch: vi.fn(),
        }}
      />
    );
    expect(screen.getByText('$100.00')).toBeInTheDocument();
    expect(screen.getByText('€50.00')).toBeInTheDocument();
    expect(screen.getByText('12.5 h')).toBeInTheDocument();
  });
});
