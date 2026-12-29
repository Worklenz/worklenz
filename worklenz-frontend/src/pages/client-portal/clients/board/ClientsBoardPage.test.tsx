import React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const translate = vi.hoisted(() => (_key: string, options?: Record<string, unknown>) => {
  const text =
    options?.count === 1 && options.defaultValue_one
      ? options.defaultValue_one
      : (options?.defaultValue ?? '');
  return String(text).replace(/{{(\w+)}}/g, (_match, name: string) =>
    String(options?.[name] ?? '')
  );
});

vi.mock('react-i18next', () => {
  const value = { t: translate, i18n: { language: 'en' } };
  return { useTranslation: () => value };
});

const state = vi.hoisted(() => ({
  boardParams: vi.fn(),
  board: {
    data: undefined as unknown,
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  },
  track: vi.fn(),
}));

vi.mock('@/api/client-portal/portal-board-api', () => ({
  useGetClientBoardQuery: (params: unknown) => {
    state.boardParams(params);
    return state.board;
  },
}));
vi.mock('@/hooks/useMixpanelTracking', () => {
  const value = { trackMixpanelEvent: state.track };
  return { useMixpanelTracking: () => value };
});
vi.mock('./AddClientDialog', () => ({
  AddClientDialog: ({ open }: { open: boolean }) => (open ? <div>add-client-dialog</div> : null),
}));

import type { ClientBoardRow } from '@/types/client-portal/v2/board';
import { PortalAdminContext } from '@/components/client-portal/v2/portal-staff-access';
import ClientsBoardPage from './ClientsBoardPage';
import { BOARD_PREFERENCES_KEY } from './board-helpers';

const makeRow = (overrides: Partial<ClientBoardRow> = {}): ClientBoardRow => ({
  id: 'client-1',
  name: 'Example Co',
  portal_status: 'active',
  account_owner: null,
  primary_contact: null,
  last_activity: { at: '2026-01-05T10:00:00.000Z', kind: 'comment', title: 'Draft review' },
  active_projects: 2,
  hours_this_month: 12.5,
  waiting_on_you: 1,
  outstanding: [
    { currency: 'USD', amount: 640 },
    { currency: 'EUR', amount: 100 },
  ],
  overdue_since: '2026-01-01',
  open_quotes: [],
  next_date: { date: '2026-02-03', kind: 'milestone', title: 'Beta' },
  created_at: '2025-01-01T00:00:00.000Z',
  ...overrides,
});

const loaded = (items: ClientBoardRow[], counts = { active: 1, attention: 1, all: 3 }) => ({
  data: { body: { items, total: items.length, page: 1, limit: 10, counts } },
  isLoading: false,
  isFetching: false,
  isError: false,
  refetch: vi.fn(),
});

const Location = () => {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
};

const renderPage = (url = '/worklenz/client-portal/clients') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/worklenz/client-portal/clients" element={<ClientsBoardPage />} />
        <Route path="*" element={null} />
      </Routes>
      <Location />
    </MemoryRouter>
  );

const currentLocation = () => screen.getByTestId('location').textContent;

beforeAll(() => {
  // Wide screen, so the responsive columns are all rendered.
  window.matchMedia = ((query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  state.board = loaded([makeRow()]);
});

describe('ClientsBoardPage', () => {
  it('shows each client with its portal status, work, money and next date', () => {
    renderPage();

    for (const header of ['Client', 'Last activity', 'Projects', 'Hours this month', 'Coming up']) {
      expect(screen.getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    const row = screen.getByRole('link', { name: 'Example Co' }).closest('tr') as HTMLElement;
    expect(within(row).getByText('Portal: active')).toBeInTheDocument();
    expect(within(row).getByText('12.5 h')).toBeInTheDocument();
    expect(within(row).getByText('1 item')).toBeInTheDocument();
    expect(within(row).getByText('$640.00')).toBeInTheDocument();
    expect(within(row).getByText(/100\.00/)).toBeInTheDocument();
    expect(within(row).getByText('Overdue')).toBeInTheDocument();
    expect(within(row).getByText('Feb 3, 2026')).toBeInTheDocument();
  });

  it('opens a client from its link and from anywhere on its row', async () => {
    renderPage();
    expect(screen.getByRole('link', { name: 'Example Co' })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/clients/client-1'
    );

    await userEvent.click(screen.getByText('Portal: active'));
    expect(currentLocation()).toBe('/worklenz/client-portal/clients/client-1');
  });

  it('keeps the old pages reachable', () => {
    renderPage();
    expect(screen.getByRole('link', { name: 'Manage clients and users' })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/clients/manage'
    );
    expect(screen.getByRole('link', { name: 'Portal projects' })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/projects'
    );
    expect(screen.getByRole('link', { name: /Preview as client/ })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/preview'
    );
  });

  it('sends the old ?view=users link to the manage page without loading the board', () => {
    renderPage('/worklenz/client-portal/clients?view=users');
    expect(currentLocation()).toBe('/worklenz/client-portal/clients/manage?view=users');
    expect(state.boardParams).not.toHaveBeenCalled();
  });

  it('starts on active clients by recent activity, and remembers a changed filter', async () => {
    renderPage();
    expect(state.boardParams).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: 'active', sort: 'recent_activity', page: 1 })
    );

    await userEvent.click(screen.getByRole('tab', { name: /Needs attention/ }));
    expect(state.boardParams).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: 'attention' })
    );
    expect(JSON.parse(localStorage.getItem(BOARD_PREFERENCES_KEY) as string)).toMatchObject({
      filter: 'attention',
    });
  });

  it('changes the sort and reverses it from the menu', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'Sort by Recent activity' }));
    expect(await screen.findByText('Longest overdue first')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Longest overdue first'));
    expect(state.boardParams).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'overdue' })
    );

    await userEvent.click(screen.getByRole('button', { name: 'Sort by Overdue invoices' }));
    await userEvent.click(await screen.findByText('Reverse order'));
    expect(state.boardParams).toHaveBeenLastCalledWith(
      expect.objectContaining({ sort: 'overdue', reverse: true })
    );
  });

  it('restores the remembered sort and filter', () => {
    localStorage.setItem(
      BOARD_PREFERENCES_KEY,
      JSON.stringify({ filter: 'all', sort: 'name', reverse: true })
    );
    renderPage();
    expect(state.boardParams).toHaveBeenLastCalledWith(
      expect.objectContaining({ filter: 'all', sort: 'name', reverse: true })
    );
  });

  it('searches after typing stops', async () => {
    renderPage();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search clients' }), 'exa');
    await waitFor(() =>
      expect(state.boardParams).toHaveBeenLastCalledWith(expect.objectContaining({ search: 'exa' }))
    );
    expect(state.boardParams).not.toHaveBeenCalledWith(expect.objectContaining({ search: 'e' }));
  });

  it('tells an empty workspace apart from a search with no matches', async () => {
    state.board = loaded([], { active: 0, attention: 0, all: 0 });
    renderPage();
    expect(screen.getByText(/No clients yet/)).toBeInTheDocument();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search clients' }), 'zzz');
    expect(await screen.findByText('No clients match “zzz” in this view.')).toBeInTheDocument();
    expect(screen.queryByText(/No clients yet/)).not.toBeInTheDocument();
  });

  it('offers All when the filter hides every client', async () => {
    state.board = loaded([], { active: 0, attention: 0, all: 3 });
    renderPage();
    expect(screen.getByText('No clients with active work right now.')).toBeInTheDocument();

    await userEvent.click(screen.getAllByRole('button', { name: 'Show all 3' })[0]);
    expect(state.boardParams).toHaveBeenLastCalledWith(expect.objectContaining({ filter: 'all' }));
  });

  it('offers a retry when the list cannot be loaded', async () => {
    const refetch = vi.fn();
    state.board = { ...loaded([]), data: undefined, isError: true, refetch };
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('tracks the visit once and the Add client click, then opens the dialog', async () => {
    renderPage();
    expect(state.track).toHaveBeenCalledTimes(1);
    expect(state.track.mock.calls[0][1]).toMatchObject({ page: 'clients', total_items: 3 });

    await userEvent.click(screen.getByRole('button', { name: /Add client/ }));
    expect(state.track).toHaveBeenCalledTimes(2);
    expect(state.track.mock.calls[1][1]).toMatchObject({ source: 'add_client_button' });
    expect(screen.getByText('add-client-dialog')).toBeInTheDocument();
  });

  it('gives an account owner the list without client administration', () => {
    // New elements each time: React skips a page whose elements did not change.
    const page = () => (
      <PortalAdminContext.Provider value={false}>
        <MemoryRouter>
          <ClientsBoardPage />
        </MemoryRouter>
      </PortalAdminContext.Provider>
    );
    const { rerender } = render(page());
    expect(screen.getByRole('link', { name: 'Example Co' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Portal projects' })).toBeInTheDocument();
    for (const link of ['Manage clients and users', 'Overview dashboard']) {
      expect(screen.queryByRole('link', { name: link })).not.toBeInTheDocument();
    }

    state.board = loaded([], { active: 0, attention: 0, all: 0 });
    rerender(page());
    expect(
      screen.getByText('You are not the account owner of any client right now.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Example Co' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add client/ })).not.toBeInTheDocument();
  });
});
