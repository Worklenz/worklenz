import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import HomeMyTeam from './HomeMyTeam';

const session = vi.hoisted(() => ({ role: 'Member' }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options: Record<string, unknown> = {}) => String(options.defaultValue ?? key),
  }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({ role_name: session.role }) }) }));
vi.mock('@/utils/role-permissions.utils', () => ({
  getSessionRoleName: () => session.role,
  canManageUserRole: () => false,
}));
vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { get: vi.fn().mockResolvedValue({ done: true, body: { data: [], total: 0 } }) },
}));
vi.mock('@/features/admin-center/admin-center.slice', () => ({ fetchBillingInfo: vi.fn() }));
vi.mock('@/features/settings/member/memberSlice', () => ({
  toggleInviteMemberDrawer: vi.fn(),
  toggleUpdateMemberDrawer: vi.fn(),
}));
vi.mock('@/components/settings/update-member-drawer', () => ({ default: () => null }));
vi.mock('@/components/TablePagination', () => ({ default: () => null }));
vi.mock('@/components/CustomAvatar', () => ({ default: () => null }));
vi.mock('./TeamTimeOff', () => ({ default: () => <div data-testid="time-off-tab" /> }));

const renderAt = (url: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <HomeMyTeam />
    </MemoryRouter>
  );

describe('HomeMyTeam time-off tab', () => {
  beforeEach(() => {
    session.role = 'Member';
  });

  it.each(['Member', 'Team Lead', 'Admin', 'Owner'])('%s can open the Time Off tab', async role => {
    session.role = role;
    renderAt('/worklenz/home/my-team');

    expect(screen.queryByTestId('time-off-tab')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Time Off' }));
    expect(screen.getByTestId('time-off-tab')).toBeInTheDocument();
  });

  it('opens straight on the tab from a notification link and hides "Invite Member"', () => {
    renderAt('/worklenz/home/my-team?tab=time-off&status=pending');

    expect(screen.getByTestId('time-off-tab')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Invite Member' })).toBeNull();
  });
});
