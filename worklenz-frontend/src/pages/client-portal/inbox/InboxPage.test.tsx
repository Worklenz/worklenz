import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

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
  items: [] as unknown[],
  isError: false,
  isLoading: false,
  isNarrow: false,
  params: vi.fn(),
  organizationParams: vi.fn(),
  getThread: vi.fn(() => ({})),
  refetch: vi.fn(),
  markDone: vi.fn(),
  messageError: vi.fn(),
}));

vi.mock('@/api/client-portal/portal-board-api', () => ({
  useGetPortalInboxQuery: (params: unknown) => {
    state.params(params);
    return {
      currentData:
        state.isError || state.isLoading
          ? undefined
          : {
              body: {
                items: state.items,
                counts: { all: 4, approval: 1, change_request: 1, message: 1, quote: 1 },
              },
            },
      isError: state.isError,
      refetch: state.refetch,
    };
  },
  useMarkThreadDoneMutation: () => [
    (input: unknown) => ({ unwrap: () => state.markDone(input) }),
    { isLoading: false },
  ],
  useGetClientBoardRowQuery: (id: string, options?: { skip?: boolean }) => ({
    currentData: options?.skip ? undefined : { body: { id, name: 'Zenith' } },
  }),
}));

vi.mock('@/api/client-portal/portal-access-api', () => ({
  useGetPortalOrganizationsQuery: (params: unknown) => {
    state.organizationParams(params);
    return { data: { body: { items: [{ id: 'org-1', name: 'Acme' }] } }, isLoading: false };
  },
}));

vi.mock('@/api/client-portal/portal-workflow-api', () => ({
  useGetThreadQuery: (...args: unknown[]) => state.getThread(...(args as [])),
}));

vi.mock('@/shared/antd-imports', async importOriginal => ({
  ...(await importOriginal<typeof import('@/shared/antd-imports')>()),
  message: { error: state.messageError },
}));
vi.mock('@/hooks/useDebouncedMediaQuery', () => ({ useDebouncedMediaQuery: () => state.isNarrow }));
vi.mock('@/components/client-portal/v2/PortalLoader', () => ({
  PortalLoader: () => <div>Loading</div>,
}));

vi.mock('../approvals/ApprovalDetailModal', () => ({
  ApprovalDetailModal: ({ embeddedId }: { embeddedId: string }) => (
    <div>approval detail {embeddedId}</div>
  ),
}));
vi.mock('../change-requests/ChangeRequestDetailModal', () => ({
  ChangeRequestDetailModal: ({ embeddedId }: { embeddedId: string }) => (
    <div>change detail {embeddedId}</div>
  ),
}));
vi.mock('../discussions/ThreadView', () => ({
  ThreadView: ({ threadId }: { threadId: string }) => <div>thread {threadId}</div>,
}));
vi.mock('../discussions/NewDiscussionModal', () => ({
  NewDiscussionModal: ({ onCreated }: { onCreated: (thread: { id: string }) => void }) => (
    <button type="button" onClick={() => onCreated({ id: 'th-new' })}>
      create thread
    </button>
  ),
}));
vi.mock('../share/NudgeBar', () => ({
  NudgeBar: ({ targetType, targetId }: { targetType: string; targetId: string }) => (
    <div>
      nudge bar {targetType} {targetId}
    </div>
  ),
}));

import type { InboxItem } from '@/types/client-portal/v2/inbox';
import InboxPage from './InboxPage';
import { parseInboxSelection } from './inbox-params';

const makeItem = (overrides: Partial<InboxItem>): InboxItem => ({
  id: 'cr-1',
  type: 'change_request',
  side: 'you',
  reason: 'needs_estimate',
  title: 'Add a live chat widget',
  excerpt: null,
  ref: null,
  client_id: 'org-1',
  client_name: 'Acme',
  project_id: 'p-1',
  project_name: 'Website redesign',
  updated_at: '2026-06-02T10:00:00Z',
  ...overrides,
});

const ITEMS = [
  makeItem({}),
  makeItem({
    id: 'th-1',
    type: 'message',
    reason: 'unread_message',
    title: 'Launch date',
    excerpt: 'Can we move it?',
    last_message_id: 'm-1',
  }),
  makeItem({
    id: 'a-1',
    type: 'approval',
    side: 'client',
    reason: 'awaiting_decision',
    title: 'Homepage design',
  }),
  makeItem({
    id: 'q-1',
    type: 'quote',
    side: 'client',
    reason: 'quote_sent',
    title: 'Phase two',
    ref: 'Q-0001',
  }),
];

const Location = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
};

const renderPage = (search = '') =>
  render(
    <MemoryRouter initialEntries={[`/worklenz/client-portal/inbox${search}`]}>
      <Routes>
        <Route path="/worklenz/client-portal/inbox" element={<InboxPage />} />
        <Route path="*" element={null} />
      </Routes>
      <Location />
    </MemoryRouter>
  );

const url = () => decodeURIComponent(screen.getByTestId('location').textContent ?? '');

beforeEach(() => {
  vi.clearAllMocks();
  state.items = ITEMS;
  state.isError = false;
  state.isLoading = false;
  state.isNarrow = false;
});

describe('parseInboxSelection', () => {
  it('accepts type:id and ignores anything else', () => {
    expect(parseInboxSelection('quote:q-1')).toEqual({ type: 'quote', id: 'q-1' });
    expect(parseInboxSelection('invoice:1')).toBeNull();
    expect(parseInboxSelection('quote:')).toBeNull();
    expect(parseInboxSelection('quote')).toBeNull();
    expect(parseInboxSelection(null)).toBeNull();
  });
});

describe('InboxPage', () => {
  it('groups items by who has to act and opens the first one', async () => {
    renderPage();

    const you = screen.getByRole('region', { name: 'Waiting on you' });
    const client = screen.getByRole('region', { name: 'Waiting on client' });
    expect(within(you).getAllByRole('button')).toHaveLength(2);
    expect(within(client).getAllByRole('button')).toHaveLength(2);
    expect(await screen.findByText('change detail cr-1')).toBeInTheDocument();
    expect(url()).toContain('item=change_request:cr-1');
  });

  it('keeps the type filter and the selection in the URL', async () => {
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: 'Approvals 1' }));
    expect(url()).toContain('type=approval');
    expect(state.params).toHaveBeenLastCalledWith({ type: 'approval', client_id: undefined });

    await userEvent.click(screen.getByRole('button', { name: /Homepage design/ }));
    expect(url()).toContain('item=approval:a-1');
    expect(screen.getByText('approval detail a-1')).toBeInTheDocument();
  });

  it('reads filters from the URL', () => {
    renderPage('?type=quote&client_id=org-1');

    expect(state.params).toHaveBeenCalledWith({ type: 'quote', client_id: 'org-1' });
    expect(screen.getByRole('button', { name: 'Quotes 1' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });

  it('asks the server for an opened message, so it is marked read even when cached', () => {
    renderPage('?type=approval&item=message:th-1');
    expect(screen.getByText('thread th-1')).toBeInTheDocument();
    expect(state.getThread).toHaveBeenCalledWith('th-1', { refetchOnMountOrArgChange: true });
  });

  it('marks a client message as done up to the listed message and closes it', async () => {
    state.markDone.mockResolvedValue({ done: true });
    renderPage('?item=message:th-1');
    await userEvent.click(screen.getByRole('button', { name: /Done$/ }));
    expect(state.markDone).toHaveBeenCalledWith({ threadId: 'th-1', messageId: 'm-1' });
    await waitFor(() => expect(url()).not.toContain('message:th-1'));
  });

  it('keeps the message open when marking it as done fails', async () => {
    state.markDone.mockRejectedValue({ status: 500 });
    renderPage('?item=message:th-1');
    await userEvent.click(screen.getByRole('button', { name: /Done$/ }));
    await waitFor(() => expect(state.messageError).toHaveBeenCalled());
    expect(url()).toContain('item=message:th-1');
  });

  it('does not close another item opened while the first was being marked as done', async () => {
    let finish!: () => void;
    state.markDone.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    renderPage('?item=message:th-1');
    await userEvent.click(screen.getByRole('button', { name: /Done$/ }));
    await userEvent.click(screen.getByRole('button', { name: /Homepage design/ }));
    finish();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(url()).toContain('item=approval:a-1');
  });

  it('offers Done only for a client message that waits on the team', () => {
    renderPage('?item=change_request:cr-1');
    expect(screen.queryByRole('button', { name: /Done$/ })).not.toBeInTheDocument();
  });

  it('replaces the Done bar when switching between message items so Done acts on the open item', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    state.markDone.mockResolvedValue({ done: true });
    state.items = [
      makeItem({
        id: 'th-1',
        type: 'message',
        side: 'you',
        reason: 'needs_reply',
        title: 'First conversation',
        client_id: 'org-1',
        client_name: 'Org One',
        last_message_id: 'm-1',
      }),
      makeItem({
        id: 'th-2',
        type: 'message',
        side: 'you',
        reason: 'needs_reply',
        title: 'Second conversation',
        client_id: 'org-2',
        client_name: 'Org Two',
        last_message_id: 'm-2',
      }),
      makeItem({
        id: 'a-1',
        type: 'approval',
        side: 'client',
        reason: 'awaiting_decision',
        title: 'Homepage design',
      }),
    ];

    renderPage('?item=message:th-1');
    expect(screen.getAllByRole('button', { name: /Done$/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: /Second conversation/ }));
    expect(url()).toContain('item=message:th-2');
    expect(screen.getAllByRole('button', { name: /Done$/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: /Homepage design/ }));
    expect(screen.queryByRole('button', { name: /Done$/ })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /First conversation/ }));
    expect(screen.getAllByRole('button', { name: /Done$/ })).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: /Second conversation/ }));
    const doneButtons = screen.getAllByRole('button', { name: /Done$/ });
    expect(doneButtons).toHaveLength(1);

    await userEvent.click(doneButtons[0]);
    expect(state.markDone).toHaveBeenCalledTimes(1);
    expect(state.markDone).toHaveBeenCalledWith({ threadId: 'th-2', messageId: 'm-2' });
    await waitFor(() => expect(url()).not.toContain('item=message:th-2'));
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('searches clients on the server and names a chosen client outside the loaded page', async () => {
    renderPage('?client_id=org-101');
    expect(screen.getByText('Zenith')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('combobox', { name: 'Client' }), 'zen');
    await waitFor(() =>
      expect(state.organizationParams).toHaveBeenLastCalledWith({ limit: 100, search: 'zen' })
    );
  });

  it('summarizes a quote and opens it on its own route', async () => {
    renderPage('?item=quote:q-1');

    await userEvent.click(screen.getByRole('button', { name: 'Open quote' }));
    expect(url()).toBe('/worklenz/client-portal/quotes/q-1');
  });

  it('opens the create approval flow for the filtered client', async () => {
    renderPage('?client_id=org-1');

    await userEvent.click(screen.getByRole('button', { name: /Request approval/ }));
    expect(url()).toBe('/worklenz/client-portal/approvals/new?organization_id=org-1');
  });

  it('links to the full pages and selects a newly started discussion', async () => {
    renderPage();

    expect(screen.getByRole('link', { name: 'All approvals' })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/approvals'
    );
    expect(screen.getByRole('link', { name: 'All change requests' })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/change-requests'
    );
    expect(screen.getByRole('link', { name: 'All messages' })).toHaveAttribute(
      'href',
      '/worklenz/client-portal/discussions'
    );

    await userEvent.click(screen.getByRole('button', { name: 'New discussion' }));
    await userEvent.click(screen.getByRole('button', { name: 'create thread' }));
    expect(url()).toContain('item=message:th-new');
  });

  it('shows the list first on a narrow screen, then the item with a way back', async () => {
    state.isNarrow = true;
    renderPage();

    expect(screen.queryByText('change detail cr-1')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Add a live chat widget/ }));
    expect(screen.getByText('change detail cr-1')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Waiting on you' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Back to the inbox/ }));
    expect(screen.getByRole('region', { name: 'Waiting on you' })).toBeInTheDocument();
  });

  it('has loading, empty and retry states', async () => {
    state.isLoading = true;
    const loading = renderPage();
    expect(screen.getByText('Loading')).toBeInTheDocument();
    loading.unmount();

    state.isLoading = false;
    state.items = [];
    const empty = renderPage('?type=quote');
    expect(screen.getByText('Nothing open matches these filters.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(url()).toBe('/worklenz/client-portal/inbox');
    empty.unmount();

    state.isError = true;
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetch).toHaveBeenCalled();
  });

  it('shows the nudge marker on list rows and the nudge bar for client-waiting items', () => {
    state.items = [
      makeItem({
        id: 'a-1',
        type: 'approval',
        side: 'client',
        reason: 'awaiting_decision',
        title: 'Homepage design',
        last_nudge: {
          at: new Date().toISOString(),
          by_name: 'Sam',
          channel: 'whatsapp',
          contact_name: 'Ada',
        },
      }),
    ];
    renderPage('?item=approval:a-1');
    expect(screen.getByText('Nudged today by Sam')).toBeInTheDocument();
    expect(screen.getByText('nudge bar approval a-1')).toBeInTheDocument();
  });
});
