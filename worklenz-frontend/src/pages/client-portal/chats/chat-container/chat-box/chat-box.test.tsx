import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ChatBox from './chat-box';

const mocks = vi.hoisted(() => ({
  isOwnerOrAdmin: vi.fn(),
  targets: [] as Array<{ id: string; can_message_general: boolean; projects: Array<{ id: string; name: string }> }>,
}));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => null, isOwnerOrAdmin: mocks.isOwnerOrAdmin }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (select: (state: unknown) => unknown) =>
    select({ themeReducer: { mode: 'light' }, userReducer: {} }),
}));
vi.mock('@/socket/socketContext', () => ({ useSocket: () => ({ socket: null }) }));
vi.mock('@/features/task-drawer/task-drawer.slice', () => ({}));
vi.mock('@/features/project/project.slice', () => ({}));
vi.mock('@/components/client-portal/v2', () => ({ PortalLoader: () => null }));
vi.mock('@components/CustomAvatar', () => ({ default: () => null }));
vi.mock('@/api/client-portal/client-portal-api', () => ({
  useGetOrganizationMessagesQuery: () => ({
    data: { messages: [{ id: 'm1', senderType: 'team_member', message: 'Old message' }] },
    refetch: vi.fn(),
  }),
  useGetClientProjectsQuery: () => ({ data: undefined }),
}));
vi.mock('@/api/client-portal/portal-workflow-api', () => ({
  useGetDiscussionTargetsQuery: (_arg: unknown, options?: { skip?: boolean }) => ({
    data: options?.skip ? undefined : { body: { clients: mocks.targets } },
    isLoading: false,
  }),
}));
vi.mock('../../../discussions/MessageClientModal', () => ({
  MessageClientModal: ({ target }: { target: { organizationId: string } }) => (
    <div>Discussion with {target.organizationId}</div>
  ),
}));

const openChat = () =>
  render(
    <ChatBox
      openedChat={{ id: 'client-1', clientId: 'client-1', name: 'Acme', chats_data: [], status: 'read' }}
    />
  );

describe('ChatBox', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
    mocks.targets = [];
  });

  it('shows old messages without a way to write new ones', () => {
    mocks.isOwnerOrAdmin.mockReturnValue(true);
    openChat();
    expect(screen.getByText('Old message')).toBeInTheDocument();
    expect(screen.getByText('This chat is read-only')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('lets an owner or admin start a discussion with the client', () => {
    mocks.isOwnerOrAdmin.mockReturnValue(true);
    openChat();
    fireEvent.click(screen.getByRole('button', { name: 'Start a discussion' }));
    expect(screen.getByText('Discussion with client-1')).toBeInTheDocument();
  });

  it('lets a member with discussion targets start a discussion without asking an admin', () => {
    mocks.isOwnerOrAdmin.mockReturnValue(false);
    mocks.targets = [
      { id: 'client-1', can_message_general: false, projects: [{ id: 'p-1', name: 'Portal project' }] },
    ];
    openChat();
    expect(screen.queryByText(/Ask an owner or admin/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start a discussion' }));
    expect(screen.getByText('Discussion with client-1')).toBeInTheDocument();
  });

  it('tells other members without targets who to ask', () => {
    mocks.isOwnerOrAdmin.mockReturnValue(false);
    mocks.targets = [];
    openChat();
    expect(screen.queryByRole('button', { name: 'Start a discussion' })).not.toBeInTheDocument();
    expect(screen.getByText(/Ask an owner or admin/)).toBeInTheDocument();
  });
});
