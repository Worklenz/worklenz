import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import UpgradePlanButton from './UpgradePlanButton';
import { MixpanelBillingEvents } from '@/types/mixpanel-events.types';

const {
  mockDispatch,
  mockNavigate,
  mockTrackMixpanelEvent,
  mockIsOwnerOrAdmin,
  mockGetCurrentSession,
  mockRequestUpgrade,
  mockMessageSuccess,
  mockMessageError,
} = vi.hoisted(() => ({
  mockDispatch: vi.fn(),
  mockNavigate: vi.fn(),
  mockTrackMixpanelEvent: vi.fn(),
  mockIsOwnerOrAdmin: vi.fn(),
  mockGetCurrentSession: vi.fn(),
  mockRequestUpgrade: vi.fn(),
  mockMessageSuccess: vi.fn(),
  mockMessageError: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mockDispatch,
}));

vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({
      themeReducer: { mode: 'light' },
      adminCenterReducer: { billingInfo: null },
    }),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    isOwnerOrAdmin: mockIsOwnerOrAdmin,
    getCurrentSession: mockGetCurrentSession,
  }),
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({
    trackMixpanelEvent: mockTrackMixpanelEvent,
  }),
}));

vi.mock('@/api/admin-center/billing.api.service', () => ({
  billingApiService: {
    requestUpgrade: mockRequestUpgrade,
  },
}));

vi.mock('@/features/admin-center/admin-center.slice', () => ({
  fetchBillingInfo: () => ({ type: 'adminCenter/fetchBillingInfo' }),
  openUpgradeModal: (variant?: string, source?: string) => ({
    type: 'adminCenter/openUpgradeModal',
    payload: { variant, source },
  }),
}));

vi.mock('@/shared/antd-imports', async () => {
  const actual = await vi.importActual<typeof import('@/shared/antd-imports')>('@/shared/antd-imports');
  return {
    ...actual,
    message: {
      success: mockMessageSuccess,
      error: mockMessageError,
    },
  };
});

describe('UpgradePlanButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetCurrentSession.mockReturnValue({
      subscription_type: 'free',
      appsumo_license: false,
    });
    mockIsOwnerOrAdmin.mockReturnValue(false);
    mockRequestUpgrade.mockResolvedValue({ done: true, body: { sent: true } });
  });

  it('renders "Ask admin to upgrade" for non-admin users, calls request-upgrade, shows success message, and tracks upgrade_request_sent', async () => {
    render(<UpgradePlanButton showModal redirectToBilling={false} />);

    const btn = screen.getByRole('button', { name: /Ask admin to upgrade/i });
    expect(btn).toBeInTheDocument();
    expect(mockDispatch).not.toHaveBeenCalled();

    fireEvent.click(btn);

    await waitFor(() => {
      expect(mockRequestUpgrade).toHaveBeenCalledTimes(1);
    });

    expect(mockMessageSuccess).toHaveBeenCalledWith('Upgrade request sent to your workspace admin');
    expect(mockTrackMixpanelEvent).toHaveBeenCalledWith(
      MixpanelBillingEvents.UPGRADE_REQUEST_SENT,
      expect.objectContaining({
        source_location: 'navbar_button',
        current_plan: 'free',
      })
    );
    expect(mockDispatch).not.toHaveBeenCalled();
  });

  it('shows error message and does not track upgrade_request_sent when requestUpgrade fails', async () => {
    mockRequestUpgrade.mockRejectedValue(new Error('Network error'));

    render(<UpgradePlanButton showModal redirectToBilling={false} />);
    fireEvent.click(screen.getByRole('button', { name: /Ask admin to upgrade/i }));

    await waitFor(() => {
      expect(mockMessageError).toHaveBeenCalledWith('Failed to send upgrade request');
    });
    expect(mockTrackMixpanelEvent).not.toHaveBeenCalledWith(
      MixpanelBillingEvents.UPGRADE_REQUEST_SENT,
      expect.anything()
    );
  });

  it('renders "Upgrade Plan" for owner/admin users and opens upgrade modal when showModal is true', () => {
    mockIsOwnerOrAdmin.mockReturnValue(true);

    render(<UpgradePlanButton showModal redirectToBilling={false} />);

    const btn = screen.getByRole('button', { name: /Upgrade Plan/i });
    expect(btn).toBeInTheDocument();

    fireEvent.click(btn);

    expect(mockDispatch).toHaveBeenCalledWith({
      type: 'adminCenter/openUpgradeModal',
      payload: { variant: undefined, source: 'navbar_button' },
    });
    expect(mockRequestUpgrade).not.toHaveBeenCalled();
  });
});
