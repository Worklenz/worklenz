import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useMemberActions } from './useMemberActions';

const api = vi.hoisted(() => ({
  toggleMemberActiveStatus: vi.fn(),
  delete: vi.fn(),
  removeManagerAssignment: vi.fn(),
  sendPendingInvites: vi.fn(),
  dispatch: vi.fn(),
}));

vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: {
    toggleMemberActiveStatus: api.toggleMemberActiveStatus,
    delete: api.delete,
  },
}));
vi.mock('@/api/team-management/team-management.api.service', () => ({
  teamManagementApiService: { removeManagerAssignment: api.removeManagerAssignment },
}));
vi.mock('../utils/pending-invites', () => ({ sendPendingInvites: api.sendPendingInvites }));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  fetchBillingInfo: () => 'fetchBillingInfo',
  toggleUpgradeModal: () => 'toggleUpgradeModal',
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => api.dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => null }));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ team_id: 't1' }) }),
}));
vi.mock('@/hooks/useAppSumoTracking', () => ({
  useAppSumoTracking: () => ({ trackAppSumoEvent: vi.fn() }),
}));

const reload = vi.fn();
const onTeamLeadRemoved = vi.fn();
const renderActions = () => renderHook(() => useMemberActions({ reload, onTeamLeadRemoved }));

describe('useMemberActions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reloads the list and billing after deleting', async () => {
    api.delete.mockResolvedValue({ done: true });
    const { result } = renderActions();

    await act(() => result.current.deleteMember({ id: 'm1' }));

    expect(api.delete).toHaveBeenCalledWith('m1');
    expect(reload).toHaveBeenCalled();
    expect(api.dispatch).toHaveBeenCalledWith('fetchBillingInfo');
    expect(result.current.isBusy).toBe(false);
  });

  it('opens the seat limit modal when activation has no free seat', async () => {
    const body = { error_code: 'SEAT_LIMIT_EXCEEDED', plan_seat_limit: 5 };
    api.toggleMemberActiveStatus.mockResolvedValue({ done: false, body });
    const { result } = renderActions();

    await act(() => result.current.toggleStatus({ id: 'm1', active: false }));

    expect(result.current.seatLimitData).toEqual(body);
    expect(reload).not.toHaveBeenCalled();

    act(() => result.current.upgradeFromSeatLimit());
    expect(result.current.seatLimitData).toBeNull();
    expect(api.dispatch).toHaveBeenCalledWith('toggleUpgradeModal');
  });

  it.each([
    ['deactivating frees a seat', true, 1],
    ['reactivating takes one', false, 0],
  ])('sends parked invites when %s', async (_, active, calls) => {
    api.toggleMemberActiveStatus.mockResolvedValue({ done: true });
    const { result } = renderActions();

    await act(() => result.current.toggleStatus({ id: 'm1', active }));

    expect(api.sendPendingInvites).toHaveBeenCalledTimes(calls);
  });

  it('reloads the list after the parked invites are sent', async () => {
    api.toggleMemberActiveStatus.mockResolvedValue({ done: true });
    const { result } = renderActions();

    await act(() => result.current.toggleStatus({ id: 'm1', active: true }));

    expect(api.sendPendingInvites).toHaveBeenCalledWith(expect.any(Function), 't1');
    expect(api.sendPendingInvites.mock.invocationCallOrder[0]).toBeLessThan(
      reload.mock.invocationCallOrder[0]
    );
  });

  it('reloads the list even if sending the parked invites throws', async () => {
    api.toggleMemberActiveStatus.mockResolvedValue({ done: true });
    api.sendPendingInvites.mockRejectedValueOnce(new Error('storage blocked'));
    const { result } = renderActions();

    await act(() => result.current.toggleStatus({ id: 'm1', active: true }));

    expect(reload).toHaveBeenCalled();
    expect(api.dispatch).toHaveBeenCalledWith('fetchBillingInfo');
    expect(result.current.isBusy).toBe(false);
  });

  it('updates the row after removing a team lead', async () => {
    api.removeManagerAssignment.mockResolvedValue({ done: true });
    const { result } = renderActions();

    await act(() => result.current.removeTeamLead({ id: 'm1' }));

    expect(onTeamLeadRemoved).toHaveBeenCalledWith('m1', null, null);
  });

  it('recovers when a request fails', async () => {
    api.delete.mockRejectedValue(new Error('offline'));
    const { result } = renderActions();

    await act(() => result.current.deleteMember({ id: 'm1' }));

    expect(result.current.isBusy).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
