import React from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import GlobalUpgradeModal from './GlobalUpgradeModal';

const {
  mockDispatch,
  mockTrackMixpanelEvent,
  mockGetCurrentSession,
  mockIsLtdUpgradePathEnabled,
  mockUseAppSelector,
  mockUpgradePlansSwitch,
} = vi.hoisted(() => ({
  mockDispatch: vi.fn(),
  mockTrackMixpanelEvent: vi.fn(),
  mockGetCurrentSession: vi.fn(),
  mockIsLtdUpgradePathEnabled: vi.fn(),
  mockUseAppSelector: vi.fn(),
  mockUpgradePlansSwitch: vi.fn(),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mockDispatch,
}));

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) => mockUseAppSelector(selector),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: mockGetCurrentSession,
  }),
}));

vi.mock('@/hooks/useRegionCheck', () => ({
  useRegionCheck: () => ({
    isLkrUser: false,
    regionCheckComplete: true,
  }),
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({
    trackMixpanelEvent: mockTrackMixpanelEvent,
  }),
}));

vi.mock('@/utils/subscription-utils', async () => {
  const actual = await vi.importActual<typeof import('@/utils/subscription-utils')>(
    '@/utils/subscription-utils'
  );
  return {
    ...actual,
    isLtdUpgradePathEnabled: mockIsLtdUpgradePathEnabled,
  };
});

vi.mock('@/components/admin-center/billing/drawers/upgrade-plans-per-user/UpgradePlansSwitch', () => ({
  default: (props: { expectsLtdOffer?: boolean; regionalPlans?: boolean }) => {
    mockUpgradePlansSwitch(props);
    return <div data-testid="upgrade-plans-switch" data-expects-ltd={String(props.expectsLtdOffer)} />;
  },
}));

vi.mock('@/components/admin-center/billing/drawers/upgrade-plans-lkr/upgrade-plans-lkr', () => ({
  default: () => <div data-testid="upgrade-plans-lkr" />,
}));

const realGetComputedStyle = window.getComputedStyle.bind(window);

describe('GlobalUpgradeModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(window, 'getComputedStyle').mockImplementation(elt => realGetComputedStyle(elt));
    mockIsLtdUpgradePathEnabled.mockReturnValue(true);
    mockGetCurrentSession.mockReturnValue({
      subscription_type: 'appsumo',
      appsumo_license: true,
    });
    mockUseAppSelector.mockImplementation((selector: (state: unknown) => unknown) =>
      selector({
        adminCenterReducer: {
          isUpgradeModalOpen: true,
          upgradeModalSource: 'navbar_button',
          upgradeModalVariant: 'ltd',
          billingInfo: null,
        },
      })
    );
  });

  it('passes expectsLtdOffer=true for AppSumo users when LTD upgrade path is enabled and tracks upgrade_modal_viewed with source', () => {
    render(<GlobalUpgradeModal />);

    const switchEl = screen.getByTestId('upgrade-plans-switch');
    expect(switchEl).toHaveAttribute('data-expects-ltd', 'true');
    expect(mockUpgradePlansSwitch).toHaveBeenCalledWith(
      expect.objectContaining({
        expectsLtdOffer: true,
      })
    );
    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('upgrade_modal_viewed', {
      source: 'navbar_button',
      plan_type: 'appsumo',
      variant: 'ltd',
    });
  });

  it('passes expectsLtdOffer=false for non-AppSumo users', () => {
    mockGetCurrentSession.mockReturnValue({
      subscription_type: 'free',
      appsumo_license: false,
    });

    render(<GlobalUpgradeModal />);

    const switchEl = screen.getByTestId('upgrade-plans-switch');
    expect(switchEl).toHaveAttribute('data-expects-ltd', 'false');
    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith('upgrade_modal_viewed', {
      source: 'navbar_button',
      plan_type: 'free',
      variant: 'ltd',
    });
  });

  it('does not track upgrade_modal_viewed when isLtdUpgradePathEnabled is false', () => {
    mockIsLtdUpgradePathEnabled.mockReturnValue(false);

    render(<GlobalUpgradeModal />);

    const switchEl = screen.getByTestId('upgrade-plans-switch');
    expect(switchEl).toHaveAttribute('data-expects-ltd', 'false');
    expect(mockTrackMixpanelEvent).not.toHaveBeenCalled();
  });
});
