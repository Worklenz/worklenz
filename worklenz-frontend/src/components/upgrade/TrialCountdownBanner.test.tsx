import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { TrialCountdownBanner } from './TrialCountdownBanner';

const {
  mockGetCurrentSession,
  mockIsOwnerOrAdmin,
  mockOpenUpgradeForCurrentUser,
} = vi.hoisted(() => ({
  mockGetCurrentSession: vi.fn<() => ILocalSession | null>(),
  mockIsOwnerOrAdmin: vi.fn<() => boolean>(),
  mockOpenUpgradeForCurrentUser: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: mockGetCurrentSession,
    isOwnerOrAdmin: mockIsOwnerOrAdmin,
  }),
}));

vi.mock('@/hooks/useUpgradeForCurrentUser', () => ({
  useUpgradeForCurrentUser: () => ({
    openUpgradeForCurrentUser: mockOpenUpgradeForCurrentUser,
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

const futureDateDaysFromNow = (days: number): string =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000 - 60 * 60 * 1000).toISOString();

describe('TrialCountdownBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders nothing when user is not on a Business trial', () => {
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'FREE',
    });

    const { container } = render(<TrialCountdownBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('renders Day 10 dismissible banner for owners/admins with Keep Business CTA and 24h TTL', async () => {
    const user = userEvent.setup();
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'BUSINESS_TRIAL',
      plan_trial_end_date: futureDateDaysFromNow(4),
    });

    const { unmount } = render(<TrialCountdownBanner />);

    expect(screen.getByText(/4 days left on Business/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep Business' }));
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('trial_day10_banner');

    await user.click(screen.getByRole('button', { name: /close/i }));
    unmount();

    // Re-mounting within 24h keeps the Day 10 banner dismissed
    const { container } = render(<TrialCountdownBanner />);
    expect(container.firstChild).toBeNull();
  });

  it('renders non-dismissible Day 13 banner for owners/admins when <= 1 day left', async () => {
    const user = userEvent.setup();
    mockIsOwnerOrAdmin.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'BUSINESS_TRIAL',
      plan_trial_end_date: futureDateDaysFromNow(1),
    });

    render(<TrialCountdownBanner />);

    expect(screen.getByText('Your Business trial ends tomorrow.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /close/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep Business' }));
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith('trial_day13_banner');
  });

  it('renders one-line notice for non-admin members on Day 13 and nothing on Day 10', () => {
    mockIsOwnerOrAdmin.mockReturnValue(false);
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'BUSINESS_TRIAL',
      plan_trial_end_date: futureDateDaysFromNow(4),
    });

    const { container, rerender } = render(<TrialCountdownBanner />);
    expect(container.firstChild).toBeNull();

    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'BUSINESS_TRIAL',
      plan_trial_end_date: futureDateDaysFromNow(1),
    });

    rerender(<TrialCountdownBanner />);
    expect(screen.getByText(/Your admin's trial ends/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Keep Business' })).not.toBeInTheDocument();
  });
});
