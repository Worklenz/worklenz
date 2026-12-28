import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import InviteMembersButton from './InviteMembersButton';

const { dispatch } = vi.hoisted(() => ({ dispatch: vi.fn() }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => dispatch }));
vi.mock('@/hooks/useAppSumoTracking', () => ({
  useAppSumoTracking: () => ({ trackAppSumoEvent: vi.fn() }),
}));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  toggleUpgradeModal: () => 'upgrade',
}));
vi.mock('@features/settings/member/memberSlice', () => ({
  toggleInviteMemberDrawer: () => 'invite',
}));

const renderButton = (props: { isRestricted?: boolean; hasReachedSeatLimit?: boolean } = {}) => {
  render(
    <InviteMembersButton
      isRestricted={false}
      hasReachedSeatLimit={false}
      isAppSumoUser={false}
      usedSeats={5}
      totalSeats={5}
      {...props}
    />
  );
  return screen.getByRole('button', { name: 'Add More Seats' });
};

describe('InviteMembersButton', () => {
  beforeEach(() => dispatch.mockClear());

  it('opens the invite drawer when a seat is free', () => {
    fireEvent.click(renderButton());

    expect(dispatch).toHaveBeenCalledWith('invite');
    expect(screen.queryByText('Seat Limit Reached')).toBeNull();
  });

  it('offers an upgrade at the seat limit', async () => {
    fireEvent.click(renderButton({ hasReachedSeatLimit: true }));
    fireEvent.click(await screen.findByText('Upgrade Now'));

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith('upgrade');
  });

  it('is disabled when the subscription has ended', () => {
    expect(renderButton({ isRestricted: true }).hasAttribute('disabled')).toBe(true);
  });
});
