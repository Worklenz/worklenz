import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { TrialEndModal } from './TrialEndModal';
import {
  TrialLifecycleHost,
  isTrialEndedUnseen,
  resolveLifecycleInterruption,
} from './TrialLifecycleHost';
import { getPendingLifecycleSelection } from '@/config/appsumo-promo.config';

const {
  mockMarkTrialEndScreenSeen,
  mockGetMemberOverage,
  mockSelectRetainedMembers,
  mockTrackMixpanelEvent,
  mockOpenUpgradeForCurrentUser,
  mockGetCurrentSession,
  mockIsOwnerOrAdmin,
} = vi.hoisted(() => ({
  mockMarkTrialEndScreenSeen: vi.fn(),
  mockGetMemberOverage: vi.fn(),
  mockSelectRetainedMembers: vi.fn(),
  mockTrackMixpanelEvent: vi.fn(),
  mockOpenUpgradeForCurrentUser: vi.fn(),
  mockGetCurrentSession: vi.fn<() => ILocalSession | null>(),
  mockIsOwnerOrAdmin: vi.fn<() => boolean>(),
}));

vi.mock('@/api/admin-center/plan-trial.api.service', () => ({
  PlanTrialApiService: {
    markTrialEndScreenSeen: mockMarkTrialEndScreenSeen,
  },
}));

vi.mock('@/api/admin-center/billing.api.service', () => ({
  billingApiService: {
    getMemberOverage: mockGetMemberOverage,
    selectRetainedMembers: mockSelectRetainedMembers,
  },
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({
    trackMixpanelEvent: mockTrackMixpanelEvent,
  }),
}));

vi.mock('@/hooks/useUpgradeForCurrentUser', () => ({
  useUpgradeForCurrentUser: () => ({
    openUpgradeForCurrentUser: mockOpenUpgradeForCurrentUser,
  }),
}));

const { socketHandlers, mockSocket } = vi.hoisted(() => {
  const handlers: Record<string, () => void> = {};
  return {
    socketHandlers: handlers,
    mockSocket: {
      on: (event: string, handler: () => void) => {
        handlers[event] = handler;
      },
      off: () => {},
    },
  };
});

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: mockSocket }),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: mockGetCurrentSession,
    isOwnerOrAdmin: mockIsOwnerOrAdmin,
  }),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) => {
      let text = String(options?.defaultValue ?? _key);
      if (options) {
        for (const [k, v] of Object.entries(options)) {
          if (k !== 'defaultValue') {
            text = text.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v));
          }
        }
      }
      return text;
    },
  }),
}));

describe('TrialEndModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mockMarkTrialEndScreenSeen.mockResolvedValue({ done: true, body: {} });
  });

  it('tracks trial_end_screen_viewed and marks screen seen when opened', async () => {
    render(<TrialEndModal open planName="Pro" onClose={vi.fn()} />);

    expect(screen.getByText('Your Business trial ended')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue on Pro' })).toBeInTheDocument();
    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('trial_end_screen_viewed', {
      plan_name: 'Pro',
    });
    await waitFor(() => {
      expect(mockMarkTrialEndScreenSeen).toHaveBeenCalledTimes(1);
    });
  });

  it('tracks trial_end_restore_clicked and opens upgrade on Restore Business', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(<TrialEndModal open planName="Free" onClose={onClose} />);
    await user.click(screen.getByRole('button', { name: 'Restore Business' }));

    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('trial_end_restore_clicked', {
      plan_name: 'Free',
    });
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('trial_end');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('TrialLifecycleHost & 1-interruption-per-session precedence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mockMarkTrialEndScreenSeen.mockResolvedValue({ done: true, body: {} });
  });

  it('enforces precedence: TrialEndModal > MemberOverageModal > Day13Modal > AppSumoPopup', () => {
    expect(
      resolveLifecycleInterruption({
        shouldShowTrialEnd: true,
        hasMemberOverage: true,
        shouldShowDay13: true,
        shouldShowAppSumo: true,
        sessionClaimed: false,
      })
    ).toBe('trial_end');

    expect(
      resolveLifecycleInterruption({
        shouldShowTrialEnd: false,
        hasMemberOverage: true,
        shouldShowDay13: true,
        shouldShowAppSumo: true,
        sessionClaimed: false,
      })
    ).toBe('member_overage');

    expect(
      resolveLifecycleInterruption({
        shouldShowTrialEnd: false,
        hasMemberOverage: false,
        shouldShowDay13: true,
        shouldShowAppSumo: true,
        sessionClaimed: false,
      })
    ).toBe('day_13');

    expect(
      resolveLifecycleInterruption({
        shouldShowTrialEnd: false,
        hasMemberOverage: false,
        shouldShowDay13: false,
        shouldShowAppSumo: true,
        sessionClaimed: false,
      })
    ).toBe('appsumo');

    expect(
      resolveLifecycleInterruption({
        shouldShowTrialEnd: true,
        hasMemberOverage: true,
        shouldShowDay13: true,
        shouldShowAppSumo: true,
        sessionClaimed: true,
      })
    ).toBeNull();
  });

  it('does not report a trial end for an over-limit organization without an expired trial', () => {
    expect(
      isTrialEndedUnseen({ downgrade_grace_ends_at: '2026-12-01T00:00:00Z' } as ILocalSession)
    ).toBe(false);
  });

  it('shows TrialEndModal and non-blocking MemberOverageBanner when both exist', async () => {
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      post_trial_plan_name: 'Free',
      last_expired_trial_id: 'trial-1',
      downgrade_grace_ends_at: '2026-12-01T00:00:00Z',
      trial_end_screen_seen_at: null,
    });
    mockGetMemberOverage.mockResolvedValue({
      done: true,
      body: {
        isOverLimit: true,
        seatLimit: 5,
        activeCount: 7,
        members: [{ id: '1', name: 'User', email: 'user@example.com' }],
      },
    });

    render(<TrialLifecycleHost />);

    await waitFor(() => {
      expect(screen.getByText('Your Business trial ended')).toBeInTheDocument();
      expect(screen.getByText('Your plan covers 5 members, you have 7.')).toBeInTheDocument();
    });
    expect(screen.queryByText('Manage team member access')).not.toBeInTheDocument();
  });

  it('leaves no lifecycle selection pending after a refresh that changes nothing', async () => {
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({ team_id: 'team-1' });
    mockGetMemberOverage.mockResolvedValue({ done: true, body: { isOverLimit: false } });

    render(<TrialLifecycleHost />);
    await waitFor(() => expect(getPendingLifecycleSelection()).toBeNull());

    act(() => socketHandlers['org:entitlements_updated']());
    await waitFor(() => expect(mockGetMemberOverage).toHaveBeenCalledTimes(2));

    expect(getPendingLifecycleSelection()).toBeNull();
  });

  it('does not carry a member selection over to another organization', async () => {
    const user = userEvent.setup();
    const overageFor = (owner: string) => ({
      done: true,
      body: {
        isOverLimit: true,
        seatLimit: 2,
        activeCount: 3,
        retainedEmails: [],
        members: [
          { name: 'Owner', email: owner, is_owner: true },
          { name: 'Alice', email: 'alice@example.com' },
          { name: 'Bob', email: 'bob@example.com' },
        ],
      },
    });
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({ team_id: 'team-1' });
    mockGetMemberOverage.mockResolvedValue(overageFor('first@example.com'));

    render(<TrialLifecycleHost />);
    await user.click(await screen.findByLabelText('Alice'));
    expect(screen.getByLabelText('Alice')).toBeChecked();

    mockGetMemberOverage.mockResolvedValue(overageFor('second@example.com'));
    act(() => socketHandlers['org:entitlements_updated']());

    await waitFor(() => expect(screen.getByLabelText('Alice')).not.toBeChecked());
  });

  it.each([
    {
      name: 'keeps newer numbers',
      refreshed: { isOverLimit: true, seatLimit: 2, activeCount: 4 },
      banner: 'Your plan covers 2 members, you have 4.',
    },
    {
      name: 'does not restore a cleared overage',
      refreshed: { isOverLimit: false },
      banner: null,
    },
  ])('$name when a save finishes after a refresh', async ({ refreshed, banner }) => {
    const user = userEvent.setup();
    const members = [{ name: 'Owner', email: 'owner@example.com', is_owner: true }];
    let finishSave: (response: { done: boolean }) => void = () => {};
    mockSelectRetainedMembers.mockReturnValue(
      new Promise(resolve => {
        finishSave = resolve;
      })
    );
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({ team_id: 'team-1' });
    mockGetMemberOverage.mockResolvedValue({
      done: true,
      body: { isOverLimit: true, seatLimit: 3, activeCount: 4, members },
    });

    render(<TrialLifecycleHost />);
    await user.click(await screen.findByRole('button', { name: 'Save selection' }));

    mockGetMemberOverage.mockResolvedValue({ done: true, body: { ...refreshed, members } });
    await act(async () => socketHandlers['org:entitlements_updated']());
    await act(async () => finishSave({ done: true }));

    expect(screen.queryByText('Your plan covers 3 members, you have 4.')).not.toBeInTheDocument();
    if (banner) expect(screen.getAllByText(banner).length).toBeGreaterThan(0);
  });

  it.each([
    { name: 'keeps', teamId: 'team-1', failure: 'rejected', shown: true },
    { name: 'drops', teamId: 'team-2', failure: 'rejected', shown: false },
    { name: 'drops', teamId: 'team-2', failure: 'not done', shown: false },
  ])(
    '$name the overage when a refresh for $teamId is $failure',
    async ({ teamId, failure, shown }) => {
      mockIsOwnerOrAdmin.mockReturnValue(true);
      mockGetCurrentSession.mockReturnValue({ team_id: 'team-1' });
      mockGetMemberOverage.mockResolvedValue({
        done: true,
        body: {
          isOverLimit: true,
          seatLimit: 3,
          activeCount: 4,
          members: [{ name: 'Owner', email: 'owner@example.com', is_owner: true }],
        },
      });

      render(<TrialLifecycleHost />);
      await screen.findByLabelText('Owner');

      mockGetCurrentSession.mockReturnValue({ team_id: teamId });
      if (failure === 'rejected') mockGetMemberOverage.mockRejectedValue(new Error('offline'));
      else mockGetMemberOverage.mockResolvedValue({ done: false });
      await act(async () => socketHandlers['org:entitlements_updated']());

      await waitFor(() => expect(Boolean(screen.queryByLabelText('Owner'))).toBe(shown));
    }
  );
});
