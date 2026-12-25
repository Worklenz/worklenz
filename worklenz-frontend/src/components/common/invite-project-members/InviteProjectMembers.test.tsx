import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InviteProjectMembers from './InviteProjectMembers';

const api = vi.hoisted(() => ({ inviteByEmail: vi.fn(), parkInvite: vi.fn() }));

vi.mock('@/api/project-members/project-members.api.service', () => ({
  projectMembersApiService: {
    inviteByEmail: api.inviteByEmail,
    getInvitationLinkStatus: vi.fn().mockResolvedValue({ done: false }),
  },
}));
vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { getAll: vi.fn().mockResolvedValue({ done: false }) },
}));
vi.mock('@/utils/pending-invite-storage', () => ({
  parkInvite: api.parkInvite,
  PENDING_PROJECT_INVITE_KEY: 'pendingProjectInvite',
}));
vi.mock('@/components/common/seat-limit-modal', () => ({
  SeatLimitModal: ({ onDeactivate }: { onDeactivate: () => void }) => (
    <button onClick={onDeactivate}>deactivate-someone</button>
  ),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => true }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    isOwnerOrAdmin: () => true,
    getCurrentSession: () => ({ team_id: 't1' }),
  }),
}));
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent: vi.fn() }),
}));

describe('InviteProjectMembers', () => {
  beforeEach(() => vi.clearAllMocks());

  it('parks only the invites the seat limit blocked', async () => {
    api.inviteByEmail.mockImplementation(async ({ email }: { email: string }) =>
      email === 'added@example.com'
        ? { done: true }
        : { done: false, body: { error_code: 'SEAT_LIMIT_EXCEEDED' } }
    );
    const user = userEvent.setup();
    render(<InviteProjectMembers projectId="p1" projectName="Website" />);

    await user.type(
      screen.getByRole('combobox', { name: 'projectInvite_emailLabel' }),
      'added@example.com,blocked@example.com,'
    );
    await user.click(screen.getByRole('button', { name: 'projectInvite_inviteButton' }));
    await user.click(await screen.findByText('deactivate-someone'));

    expect(api.parkInvite).toHaveBeenCalledWith(
      'pendingProjectInvite',
      expect.objectContaining({ emails: ['blocked@example.com'] }),
      't1'
    );
  });
});
