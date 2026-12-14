import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { LockedBusinessWidgets } from './LockedBusinessWidgets';

const {
  mockGetCurrentSession,
  mockTrackMixpanelEvent,
  mockOpenUpgradeForCurrentUser,
} = vi.hoisted(() => ({
  mockGetCurrentSession: vi.fn<() => ILocalSession | null>(),
  mockTrackMixpanelEvent: vi.fn(),
  mockOpenUpgradeForCurrentUser: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: mockGetCurrentSession,
  }),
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

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? _key),
  }),
}));

describe('LockedBusinessWidgets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders nothing for Business users', () => {
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'PADDLE',
      plan_name: 'Business Plan',
    });

    const { container } = render(<LockedBusinessWidgets />);
    expect(container.firstChild).toBeNull();
    expect(mockTrackMixpanelEvent).not.toHaveBeenCalled();
  });

  it('renders 3 sample-data-only widgets for non-Business users and tracks locked_widget_viewed', () => {
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      team_name: 'Acme Secret Org',
      name: 'Jane Secret',
      subscription_type: 'FREE',
    });

    render(<LockedBusinessWidgets />);

    expect(screen.getByText('Team utilization')).toBeInTheDocument();
    expect(screen.getByText('Project margin')).toBeInTheDocument();
    expect(screen.getByText('Client portal activity')).toBeInTheDocument();

    // Sample data is rendered, never real org/user data
    expect(screen.getByText('Website Redesign')).toBeInTheDocument();
    expect(screen.queryByText(/Acme Secret Org/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Jane Secret/)).not.toBeInTheDocument();

    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('locked_widget_viewed', {
      widgets: ['team_utilization', 'project_margin', 'client_portal_activity'],
    });
  });

  it('fires locked_widget_cta_clicked and opens upgrade flow on CTA click', async () => {
    const user = userEvent.setup();
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'FREE',
    });

    render(<LockedBusinessWidgets />);

    const ctaButtons = screen.getAllByRole('button', { name: 'Unlock with Business' });
    expect(ctaButtons).toHaveLength(3);

    await user.click(ctaButtons[0]);

    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('locked_widget_cta_clicked', {
      widget: 'team_utilization',
    });
    expect(mockOpenUpgradeForCurrentUser).toHaveBeenCalledWith(
      'locked_widget_team_utilization'
    );
  });

  it('dismisses for 30 days via the "..." menu', async () => {
    const user = userEvent.setup();
    mockGetCurrentSession.mockReturnValue({
      team_id: 'team-1',
      subscription_type: 'FREE',
    });

    const { unmount } = render(<LockedBusinessWidgets />);

    const menuButtons = screen.getAllByRole('button', { name: 'Widget options' });
    await user.click(menuButtons[0]);
    await user.click(screen.getByText('Hide for 30 days'));

    expect(screen.queryByText('Team utilization')).not.toBeInTheDocument();
    unmount();

    // Re-mounting within 30 days stays dismissed
    const { container } = render(<LockedBusinessWidgets />);
    expect(container.firstChild).toBeNull();
  });
});
