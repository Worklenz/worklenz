import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { TrialUpgradeModal } from './TrialUpgradeModal';

const {
  mockGetCurrentSession,
  mockOpenUpgradeForCurrentUser,
  mockStartBusinessTrial,
} = vi.hoisted(() => ({
  mockGetCurrentSession: vi.fn<() => ILocalSession | null>(),
  mockOpenUpgradeForCurrentUser: vi.fn(),
  mockStartBusinessTrial: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: mockGetCurrentSession,
  }),
}));

vi.mock('@/hooks/useUpgradeForCurrentUser', () => ({
  useUpgradeForCurrentUser: () => ({
    openUpgradeForCurrentUser: mockOpenUpgradeForCurrentUser,
  }),
}));

vi.mock('@/api/admin-center/plan-trial.api.service', () => ({
  PlanTrialApiService: {
    startBusinessTrial: mockStartBusinessTrial,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? _key),
  }),
}));

describe('TrialUpgradeModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'FREE',
    });
    mockStartBusinessTrial.mockResolvedValue({ done: true, body: {} });
  });

  it('renders trial-eligible CTAs and starts Business trial on primary click', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <TrialUpgradeModal
        open
        onClose={onClose}
        audienceOverride="trial_eligible"
        source="home_banner"
      />
    );

    expect(screen.getByText('Unlock the full Worklenz Business suite')).toBeInTheDocument();
    expect(screen.getByText('Resource & team utilization')).toBeInTheDocument();
    expect(screen.getByText('Project budgets & margins')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start 14-day free trial' }));
    await waitFor(() => {
      expect(mockStartBusinessTrial).toHaveBeenCalledTimes(1);
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('renders Life Time Deal copy (never AppSumo) for ltd_with_trial audience', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <TrialUpgradeModal
        open
        onClose={onClose}
        audienceOverride="ltd_with_trial"
        source="ltd_banner"
      />
    );

    expect(screen.getByText('Life Time Deal member offer')).toBeInTheDocument();
    expect(screen.queryByText(/AppSumo/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'See Life Time Deal upgrade' }));
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('ltd_banner');
    expect(onClose).toHaveBeenCalled();
  });

  it('renders Life Time Deal upgrade CTA for ltd_without_trial audience', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <TrialUpgradeModal
        open
        onClose={onClose}
        audienceOverride="ltd_without_trial"
        source="ltd_locked"
      />
    );

    await user.click(
      screen.getByRole('button', { name: 'Upgrade Life Time Deal to Business' })
    );
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('ltd_locked');
    expect(onClose).toHaveBeenCalled();
  });

  it('renders Upgrade to Business CTA for trial_used non-LTD audience', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <TrialUpgradeModal
        open
        onClose={onClose}
        audienceOverride="trial_used"
        source="locked_feature"
      />
    );

    await user.click(screen.getByRole('button', { name: 'Upgrade to Business' }));
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('locked_feature');
    expect(onClose).toHaveBeenCalled();
  });
});
