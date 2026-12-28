import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { DiscussionTargetClient, Thread } from '@/types/client-portal/v2';

const mocks = vi.hoisted(() => ({
  hasBusinessAccess: true,
  isOwnerOrAdmin: false,
  threads: [] as Thread[],
  threadsError: false,
  targetsError: false,
  refetchTargets: vi.fn(),
  legacyChats: [] as Array<Record<string, unknown>>,
  targets: [] as DiscussionTargetClient[],
  realtimeSync: vi.fn(),
  navigate: vi.fn(),
  isDesktop: true,
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? _key).replace(/{{(\w+)}}/g, (_m, name: string) =>
        String(options?.[name] ?? '')
      ),
    i18n: { language: 'en' },
  }),
}));

vi.mock('react-router-dom', async importOriginal => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({ themeReducer: { mode: 'light' }, updatesReducer: { updatesList: [] } }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: () => ({ id: 'user-1', subscription_type: 'business' }),
    isOwnerOrAdmin: () => mocks.isOwnerOrAdmin,
  }),
}));
vi.mock('@/utils/subscription-utils', () => ({
  canUseFeature: () => mocks.hasBusinessAccess,
}));
vi.mock('@/hooks/useClientPortalRealtimeSync', () => ({
  useClientPortalRealtimeSync: () => mocks.realtimeSync(),
}));
vi.mock('@/hooks/useAppSumoTracking', () => ({
  useAppSumoTracking: () => ({ trackAppSumoEvent: vi.fn() }),
}));
vi.mock('@/hooks/useResponsive', () => ({
  useResponsive: () => ({ isDesktop: mocks.isDesktop }),
}));
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: null }) }));
vi.mock('@/api/projects/comments/project-comments.api.service', () => ({
  projectCommentsApiService: {
    getInboxConversations: vi.fn().mockResolvedValue({ done: true, body: [] }),
    markConversationRead: vi.fn().mockResolvedValue({ done: true }),
  },
}));
vi.mock('@/api/client-portal/client-portal-api', () => ({
  useGetOrganizationChatsQuery: () => ({
    data: { body: mocks.legacyChats },
    isLoading: false,
  }),
}));
vi.mock('@/api/client-portal/portal-workflow-api', () => ({
  useGetThreadsQuery: () => ({
    data: mocks.threadsError ? undefined : { body: { items: mocks.threads, total: mocks.threads.length, page: 1, limit: 100 } },
    isLoading: false,
    isError: mocks.threadsError,
    refetch: vi.fn(),
  }),
  useGetDiscussionTargetsQuery: (_arg: unknown, options?: { skip?: boolean }) => ({
    data: options?.skip || mocks.targetsError ? undefined : { body: { clients: mocks.targets } },
    isLoading: false,
    isError: mocks.targetsError,
    refetch: mocks.refetchTargets,
  }),
}));

vi.mock('@/pages/client-portal/discussions/ThreadView', () => ({
  ThreadView: ({ threadId, onBack }: { threadId: string; onBack?: () => void }) => (
    <div data-testid="thread-view">
      <span>Open thread {threadId}</span>
      {onBack && (
        <button type="button" onClick={onBack}>
          Back
        </button>
      )}
    </div>
  ),
}));

vi.mock('@/pages/client-portal/discussions/NewDiscussionModal', () => ({
  NewDiscussionModal: ({
    onClose,
    onCreated,
  }: {
    onClose: () => void;
    onCreated: (thread: Thread) => void;
  }) => (
    <div data-testid="new-discussion-modal">
      <button
        type="button"
        onClick={() =>
          onCreated({
            id: 'th-created',
            ref_no: 'DS-000099',
            organization_id: 'org-1',
            organization_name: 'Client One',
            project_id: null,
            project_name: null,
            context: { type: 'client', ref_id: null, label: 'General' },
            unread: false,
            hidden_from_client: false,
            last_message: { text: 'Started', visibility: 'client', at: '2026-06-05T10:00:00Z', attachment_count: 0 },
            messages: [],
          })
        }
      >
        Create discussion
      </button>
      <button type="button" onClick={onClose}>
        Close
      </button>
    </div>
  ),
}));

vi.mock('./components/NewChatModal', () => ({ default: () => null }));
vi.mock('./components/PinnedMessagesPanel', () => ({ default: () => null }));
vi.mock('@/pages/client-portal/chats/chat-container/chat-box/chat-box', () => ({
  default: ({ openedChat }: { openedChat: { name: string } }) => <div>Legacy chat {openedChat.name}</div>,
}));
vi.mock('@/pages/projects/project-view-1/updates/project-view-updates', () => ({
  default: () => <div>Project updates</div>,
}));

import HomeInboxView from './HomeInboxView';

const makeThread = (overrides: Partial<Thread> = {}): Thread => ({
  id: 'th-1',
  ref_no: 'DS-000001',
  organization_id: 'org-1',
  organization_name: 'Client Alpha',
  project_id: null,
  project_name: null,
  context: { type: 'client', ref_id: null, label: 'General' },
  unread: true,
  hidden_from_client: false,
  last_message: {
    text: '<p>General question</p>',
    visibility: 'client',
    at: '2026-06-05T09:00:00Z',
    attachment_count: 0,
  },
  messages: [],
  ...overrides,
});

const renderInbox = (initialEntry = '/worklenz/home/inbox') =>
  render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/worklenz/home/inbox" element={<HomeInboxView />} />
      </Routes>
    </MemoryRouter>
  );

describe('HomeInboxView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.hasBusinessAccess = true;
    mocks.isOwnerOrAdmin = false;
    mocks.isDesktop = true;
    mocks.threadsError = false;
  mocks.targetsError = false;
    mocks.threads = [];
    mocks.legacyChats = [];
    mocks.targets = [];
  });

  it('lists discussions on the Clients tab with client name, topic, unread state, and preview', async () => {
    mocks.threads = [
      makeThread({
        id: 'th-general',
        organization_name: 'Client Alpha',
        project_id: null,
        project_name: null,
        context: { type: 'client', ref_id: null, label: 'General' },
        unread: true,
        last_message: { text: 'Need invoice copy', visibility: 'client', at: '2026-06-05T10:00:00Z', attachment_count: 0 },
      }),
      makeThread({
        id: 'th-task',
        organization_name: 'Client Beta',
        project_id: 'p-1',
        project_name: 'Website Redesign',
        context: { type: 'task', ref_id: 't-1', label: 'Task: Hero banner' },
        unread: false,
        last_message: { text: 'Updated mockup', visibility: 'client', at: '2026-06-04T09:00:00Z', attachment_count: 0 },
      }),
    ];

    renderInbox();
    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));

    expect(await screen.findByText('Client Alpha')).toBeInTheDocument();
    expect(screen.getByText(/General conversation/)).toBeInTheDocument();
    expect(screen.getByText('Need invoice copy')).toBeInTheDocument();
    expect(screen.getByLabelText('Unread')).toBeInTheDocument();

    expect(screen.getByText('Client Beta')).toBeInTheDocument();
    expect(screen.getByText(/Website Redesign · Task: Hero banner/)).toBeInTheDocument();
    expect(screen.getByText('Updated mockup')).toBeInTheDocument();
    expect(mocks.realtimeSync).toHaveBeenCalled();
  });

  it('opens a deep-linked ?thread=<id> on the Clients tab even when it is not in the loaded page', () => {
    mocks.threads = [makeThread({ id: 'th-1' })];
    renderInbox('/worklenz/home/inbox?thread=th-outside-page');

    expect(screen.getByTestId('thread-view')).toHaveTextContent('Open thread th-outside-page');
  });

  it('counts only unread discussions in the badge and keeps legacy chats collapsed in Older chats', async () => {
    mocks.threads = [makeThread({ id: 'th-1', unread: true })];
    mocks.legacyChats = [
      {
        id: 'legacy-1',
        clientId: 'org-9',
        clientName: 'Legacy Client',
        lastMessage: 'Old history message',
        unreadCount: 5,
      },
    ];

    renderInbox();

    const clientsTab = screen.getByRole('button', { name: /Clients/ });
    expect(clientsTab).toHaveTextContent('1');
    expect(clientsTab).not.toHaveTextContent('6');

    fireEvent.click(clientsTab);
    const olderToggle = await screen.findByRole('button', { name: /Older chats/ });
    expect(olderToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Legacy Client')).not.toBeInTheDocument();

    fireEvent.click(olderToggle);
    expect(olderToggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Legacy Client')).toBeInTheDocument();
  });

  it('does not say there are no conversations when only older chats match', async () => {
    mocks.legacyChats = [{ id: 'legacy-1', clientId: 'org-9', clientName: 'Legacy Client', lastMessage: 'Old' }];
    renderInbox();
    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    fireEvent.change(screen.getByPlaceholderText('Search chats'), { target: { value: 'Legacy' } });

    expect(await screen.findByRole('button', { name: /Older chats/ })).toBeInTheDocument();
    expect(screen.queryByText('No conversations found')).not.toBeInTheDocument();
  });

  it('shows a preview with angle brackets as it was written', async () => {
    mocks.threads = [makeThread({ id: 'th-1', last_message: { text: 'Use <code> here', visibility: 'client', at: '2026-06-05T09:00:00Z', attachment_count: 0 } })];
    renderInbox();
    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(await screen.findByText(/Use <code> here/)).toBeInTheDocument();
  });

  it('offers a retry when the available clients cannot be loaded', () => {
    mocks.targetsError = true;
    renderInbox();
    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(screen.getByText('Could not load available clients and projects.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(mocks.refetchTargets).toHaveBeenCalled();
  });

  it('opens no discussion by itself, because opening one marks it read', () => {
    mocks.threads = [makeThread({ id: 'th-1', unread: true })];
    renderInbox();
    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(screen.getByText('Select a conversation to view messages')).toBeInTheDocument();
  });

  it('hides the Older chats group when there are no legacy chats', () => {
    mocks.threads = [makeThread({ id: 'th-1' })];
    mocks.legacyChats = [];
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(screen.queryByRole('button', { name: /Older chats/ })).not.toBeInTheDocument();
  });

  it('shows New chat on Clients tab for members with targets and opens the created thread inside Inbox', () => {
    mocks.isOwnerOrAdmin = false;
    mocks.targets = [
      { id: 'org-1', name: 'Client Alpha', can_message_general: false, active_user_count: 1, projects: [{ id: 'p-1', name: 'Portal A' }] },
    ];
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(screen.getByTestId('new-discussion-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Create discussion' }));
    expect(screen.getByTestId('thread-view')).toHaveTextContent('Open thread th-created');
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('hides New chat on Clients tab when the member has no targets', () => {
    mocks.isOwnerOrAdmin = false;
    mocks.targets = [];
    mocks.threads = [makeThread({ id: 'th-1' })];
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
  });

  it('keeps the Business-plan lock on the Clients tab', () => {
    mocks.hasBusinessAccess = false;
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(screen.getByText('Client Chat Locked')).toBeInTheDocument();
    expect(mocks.realtimeSync).not.toHaveBeenCalled();
  });

  it('supports search filtering on discussions', async () => {
    mocks.threads = [
      makeThread({ id: 'th-1', organization_name: 'Client Alpha', last_message: { text: 'Invoice inquiry', visibility: 'client', at: '2026-06-05T09:00:00Z', attachment_count: 0 } }),
      makeThread({ id: 'th-2', organization_name: 'Client Beta', last_message: { text: 'Design feedback', visibility: 'client', at: '2026-06-04T09:00:00Z', attachment_count: 0 } }),
    ];
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    expect(await screen.findByText('Client Beta')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Search chats'), { target: { value: 'Design' } });

    expect(screen.queryByText('Client Alpha')).not.toBeInTheDocument();
    expect(screen.getByText('Client Beta')).toBeInTheDocument();
  });

  it('supports pinning discussions to the top of the list and selecting them', async () => {
    mocks.threads = [
      makeThread({ id: 'th-new', organization_name: 'Client Newer', last_message: { text: 'Newer', visibility: 'client', at: '2026-06-05T10:00:00Z', attachment_count: 0 } }),
      makeThread({ id: 'th-old', organization_name: 'Client Older', last_message: { text: 'Older', visibility: 'client', at: '2026-06-01T10:00:00Z', attachment_count: 0 } }),
    ];
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    const olderRow = await screen.findByRole('button', { name: /Client Older/ });
    fireEvent.mouseEnter(olderRow);
    fireEvent.click(screen.getByRole('button', { name: 'Pin chat' }));

    const rows = screen.getAllByRole('button', { name: /Client (Newer|Older)/ });
    expect(rows[0]).toHaveTextContent('Client Older');
    expect(rows[1]).toHaveTextContent('Client Newer');

    fireEvent.click(olderRow);
    expect(screen.getByTestId('thread-view')).toHaveTextContent('Open thread th-old');
  });

  it('supports mobile master/detail switching with a back button', async () => {
    mocks.isDesktop = false;
    mocks.threads = [makeThread({ id: 'th-1', organization_name: 'Client Mobile' })];
    renderInbox();

    fireEvent.click(screen.getByRole('button', { name: /Clients/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Client Mobile/ }));
    expect(screen.getByTestId('thread-view')).toHaveTextContent('Open thread th-1');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: /Client Mobile/ })).toBeInTheDocument();
  });
});
