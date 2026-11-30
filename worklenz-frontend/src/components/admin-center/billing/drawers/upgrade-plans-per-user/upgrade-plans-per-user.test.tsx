import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ILocalSession } from '@/types/auth/local-session.types';

const dispatch = vi.fn();
let billingInfo: Record<string, unknown> = { total_used: 5 };

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (options?.returnObjects) return [`${key}.one`, `${key}.two`];
      return options && Object.keys(options).length ? `${key} ${JSON.stringify(options)}` : key;
    },
  }),
}));
const trackMixpanelEvent = vi.fn();
vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({ trackMixpanelEvent }),
}));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => dispatch }));
vi.mock('@/hooks/useAppSelector', () => ({
  useAppSelector: (selector: (state: unknown) => unknown) =>
    selector({ adminCenterReducer: { billingInfo } }),
}));
let session: ILocalSession = { team_id: 'team-1', subscription_type: 'PADDLE' };
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ setCurrentSession: vi.fn(), getCurrentSession: () => session }),
}));
vi.mock('@/features/admin-center/admin-center.slice', () => ({
  fetchBillingInfo: () => ({ type: 'fetchBillingInfo' }),
  fetchStorageInfo: () => ({ type: 'fetchStorageInfo' }),
  closeUpgradeModal: () => ({ type: 'closeUpgradeModal' }),
  toggleUpgradeModal: () => ({ type: 'toggleUpgradeModal' }),
}));
vi.mock('@/features/user/userSlice', () => ({
  setUser: (user: unknown) => ({ type: 'setUser', payload: user }),
}));
vi.mock('@/utils/session-helper', () => ({ setSession: vi.fn() }));
vi.mock('@/utils/errorLogger', () => ({ default: { error: vi.fn() } }));
vi.mock('@/api/auth/auth.api.service', () => ({
  authApiService: { verify: vi.fn(async () => ({ authenticated: false })) },
}));

const changePlan = vi.fn();
const switchToFreePlan = vi.fn();
vi.mock('@/api/admin-center/admin-center.api.service', () => ({
  adminCenterApiService: {
    changePlan: (id: string) => changePlan(id),
    switchToFreePlan: (teamId: string) => switchToFreePlan(teamId),
  },
}));

const upgradeToPaidPlan = vi.fn();
const getPerUserPlans = vi.fn();
vi.mock('@/api/admin-center/billing.api.service', () => ({
  billingApiService: {
    upgradeToPaidPlan: (...args: unknown[]) => upgradeToPaidPlan(...args),
    getPerUserPlans: () => getPerUserPlans(),
  },
}));

const openPaddleBillingCheckout = vi.fn(async () => undefined);
vi.mock('@/utils/paddle-billing-checkout', () => ({
  isPaddleBillingCheckout: (data: { provider?: string }) => data.provider === 'paddle_billing',
  openPaddleBillingCheckout: (...args: unknown[]) => openPaddleBillingCheckout(...(args as [])),
}));

vi.mock('../upgrade-plans-lkr/upgrade-plans-lkr', () => ({
  default: () => <div>regional-upgrade-plans</div>,
}));

vi.mock('@/components/admin-center/billing/drawers/upgrade-plans/UpgradePlans', () => ({
  default: () => <div>legacy-upgrade-plans</div>,
}));

import PerUserUpgradePlans from './PerUserUpgradePlans';
import { authApiService } from '@/api/auth/auth.api.service';
import type { ILegacyCheckoutEvent } from '@/utils/paddle-billing-checkout';
import UpgradePlansSwitch from './UpgradePlansSwitch';
import type { IPerUserPlansResponse } from '@/api/admin-center/billing.api.service';

const plans: IPerUserPlansResponse['plans'] = [
  { id: 'pro-m', name: 'Pro monthly', plan_key: 'pro', billing_type: 'month', price: 8 },
  { id: 'pro-y', name: 'Pro annual', plan_key: 'pro', billing_type: 'year', price: 72 },
  { id: 'biz-m', name: 'Business monthly', plan_key: 'business', billing_type: 'month', price: 12 },
  { id: 'biz-y', name: 'Business annual', plan_key: 'business', billing_type: 'year', price: 120 },
];

const data = (overrides: Partial<IPerUserPlansResponse> = {}): IPerUserPlansResponse => ({
  plans,
  has_ltd_codes: false,
  has_legacy_subscription: false,
  has_billing_subscription: false,
  ...overrides,
});

const checkoutPayload = {
  provider: 'paddle_billing',
  client_token: 't',
  items: [],
  customer: { email: 'a@b.com' },
  customData: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  billingInfo = { total_used: 5 };
  session = { team_id: 'team-1', subscription_type: 'PADDLE' };
  upgradeToPaidPlan.mockResolvedValue({ done: true, body: checkoutPayload });
});

describe('PerUserUpgradePlans Free option', () => {
  it('shows Free below the paid plans', () => {
    render(<PerUserUpgradePlans data={data()} />);
    expect(screen.getByText('plans.free.name')).toBeTruthy();
    expect(screen.queryByText('plans.enterprise.name')).toBeNull();
  });

  it('hides the Free card for AppSumo customers', () => {
    render(<PerUserUpgradePlans data={data({ has_ltd_codes: true })} />);
    expect(screen.queryByText('plans.free.name')).toBeNull();
    expect(screen.queryByText('plans.enterprise.name')).toBeNull();
  });

  it('disables the Free button for a team already on Free', () => {
    session = { team_id: 'team-1', subscription_type: 'FREE' };
    render(<PerUserUpgradePlans data={data()} />);
    const buttons = screen
      .getAllByText('currentPlan')
      .map(node => node.closest('button'))
      .filter(Boolean);
    expect(buttons.length).toBe(1);
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks before switching to Free, then switches the team', async () => {
    const user = userEvent.setup();
    switchToFreePlan.mockResolvedValue({ done: true });
    render(<PerUserUpgradePlans data={data()} />);

    await user.click(screen.getByText('switchToFree'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(switchToFreePlan).not.toHaveBeenCalled();

    await user.click(screen.getByText('freeConfirm.ok'));
    await waitFor(() => expect(switchToFreePlan).toHaveBeenCalledWith('team-1'));
  });
});

describe('PerUserUpgradePlans analytics', () => {
  it('tracks the modal opening, the billing period toggle, plan selection and checkout start', async () => {
    const user = userEvent.setup();
    render(<PerUserUpgradePlans data={data()} />);
    expect(trackMixpanelEvent).toHaveBeenCalledWith('pricing_modal_opened', expect.anything());

    await user.click(screen.getByText('annual'));
    expect(trackMixpanelEvent).toHaveBeenCalledWith(
      'billing_frequency_changed',
      expect.objectContaining({ billing_frequency: 'annual' })
    );

    await user.click(screen.getAllByText('select')[0]);
    expect(trackMixpanelEvent).toHaveBeenCalledWith(
      'plan_selected',
      expect.objectContaining({ plan_key: 'pro' })
    );
    await waitFor(() =>
      expect(trackMixpanelEvent).toHaveBeenCalledWith(
        'checkout_initiated',
        expect.objectContaining({ plan_key: 'pro', seats: 5 })
      )
    );
  });
});

describe('PerUserUpgradePlans seat minimum', () => {
  it('raises the seat count to the team size when billing info arrives after mount', async () => {
    const user = userEvent.setup();
    billingInfo = {};
    const { rerender } = render(<PerUserUpgradePlans data={data()} />);

    billingInfo = { total_used: 7 };
    rerender(<PerUserUpgradePlans data={data()} />);

    await user.click(screen.getAllByText('select')[0]);
    await waitFor(() =>
      expect(upgradeToPaidPlan).toHaveBeenCalledWith('pro-m', 'per_user', 7, false)
    );
  });
});

describe('PerUserUpgradePlans', () => {
  it('shows one price per user per month, and the yearly price spread over twelve months', async () => {
    const user = userEvent.setup();
    render(<PerUserUpgradePlans data={data()} />);

    expect(screen.getByText('$8')).toBeTruthy();
    expect(screen.getByText('$12')).toBeTruthy();

    await user.click(screen.getByText('annual'));
    expect(screen.getByText('$6')).toBeTruthy();
    expect(screen.getByText('$10')).toBeTruthy();
    expect(screen.getAllByText(/billedAnnually/).length).toBe(2);
  });

  it('starts checkout for the selected plan with the active user count as seats', async () => {
    const user = userEvent.setup();
    render(<PerUserUpgradePlans data={data()} />);

    await user.click(screen.getAllByText('select')[0]);

    await waitFor(() => expect(openPaddleBillingCheckout).toHaveBeenCalledTimes(1));
    expect(upgradeToPaidPlan).toHaveBeenCalledWith('pro-m', 'per_user', 5, false);
    expect((openPaddleBillingCheckout.mock.calls[0] as unknown[])[0]).toBe(checkoutPayload);
  });

  it('closes pricing immediately and refreshes the session again after a late webhook', async () => {
    const user = userEvent.setup();
    const unwrap = vi
      .fn()
      .mockResolvedValueOnce({ plan_id: 'free' })
      .mockResolvedValue({ billing_provider: 'paddle_billing', plan_id: 'pro-m', total_seats: 5 });
    dispatch.mockReturnValue({ unwrap });
    vi.mocked(authApiService.verify).mockResolvedValue({
      authenticated: true,
      user: session,
      auth_error: '',
      message: '',
    });
    const view = render(<PerUserUpgradePlans data={data()} />);
    await user.click(screen.getAllByText('select')[0]);
    await waitFor(() => expect(openPaddleBillingCheckout).toHaveBeenCalledTimes(1));
    const callback = (openPaddleBillingCheckout.mock.calls[0] as unknown[])[1] as (
      event: ILegacyCheckoutEvent
    ) => void;
    vi.useFakeTimers();
    try {
      await act(async () => callback({ event: 'Checkout.Complete' }));
      expect(dispatch).toHaveBeenCalledWith({ type: 'closeUpgradeModal' });
      expect(authApiService.verify).toHaveBeenCalledTimes(1);
      view.unmount();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(authApiService.verify).toHaveBeenCalledTimes(2);
      expect(dispatch).toHaveBeenCalledWith({ type: 'fetchStorageInfo' });
      expect(dispatch).toHaveBeenCalledWith({ type: 'setUser', payload: session });
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(unwrap).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the annual plan when annual billing is selected', async () => {
    const user = userEvent.setup();
    render(<PerUserUpgradePlans data={data()} />);

    await user.click(screen.getByText('annual'));
    await user.click(screen.getAllByText('select')[1]);

    await waitFor(() =>
      expect(upgradeToPaidPlan).toHaveBeenCalledWith('biz-y', 'per_user', 5, false)
    );
  });

  it('asks before replacing a legacy subscription, and records the consent', async () => {
    const user = userEvent.setup();
    render(<PerUserUpgradePlans data={data({ has_legacy_subscription: true })} />);

    await user.click(screen.getAllByText('select')[0]);
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(document.querySelectorAll('.ant-modal-confirm-title').length).toBe(1); // opened once
    expect(upgradeToPaidPlan).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'legacyConfirm.ok' }));
    await waitFor(() =>
      expect(upgradeToPaidPlan).toHaveBeenCalledWith('pro-m', 'per_user', 5, true)
    );
  });

  it('does not start checkout when the legacy confirmation is declined', async () => {
    const user = userEvent.setup();
    render(<PerUserUpgradePlans data={data({ has_legacy_subscription: true })} />);

    await user.click(screen.getAllByText('select')[0]);
    await user.click(await screen.findByRole('button', { name: 'legacyConfirm.cancel' }));

    expect(upgradeToPaidPlan).not.toHaveBeenCalled();
    expect(openPaddleBillingCheckout).not.toHaveBeenCalled();
  });

  it('changes plan in place for an existing Paddle Billing subscriber', async () => {
    const user = userEvent.setup();
    changePlan.mockResolvedValue({ done: true });
    render(<PerUserUpgradePlans data={data({ has_billing_subscription: true })} />);

    await user.click(screen.getAllByText('switch')[1]);

    await waitFor(() => expect(changePlan).toHaveBeenCalledWith('biz-m'));
    expect(upgradeToPaidPlan).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: 'fetchBillingInfo' });
  });

  it('disables the current plan', () => {
    billingInfo = { total_used: 5, plan_id: 'pro-m' };
    render(<PerUserUpgradePlans data={data({ has_billing_subscription: true })} />);

    // The current card carries a tag and a disabled button, both labelled "currentPlan".
    expect(screen.getAllByText('currentPlan').length).toBe(2);
    const currentButton = screen
      .getAllByText('currentPlan')
      .map(node => node.closest('button'))
      .find(Boolean);
    expect((currentButton as HTMLButtonElement).disabled).toBe(true);
    // Only the other paid plan is left to switch to.
    expect(screen.getAllByText('switch').length).toBe(1);
    expect((screen.getByText('switch').closest('button') as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('shows the AppSumo Expansion plan with its own seat count', async () => {
    const user = userEvent.setup();
    const expansion = {
      id: 'exp-m',
      name: 'Expansion',
      plan_key: 'business_appsumo_expansion' as const,
      billing_type: 'month' as const,
      price: 6,
    };
    render(
      <PerUserUpgradePlans data={data({ plans: [...plans, expansion], has_ltd_codes: true })} />
    );

    expect(screen.getByText('plans.expansion.name')).toBeTruthy();
    expect(screen.getByText('$6')).toBeTruthy();

    await user.click(screen.getByText('select'));
    await waitFor(() =>
      expect(upgradeToPaidPlan).toHaveBeenCalledWith('exp-m', 'per_user', 1, false)
    );
  });

  it('shows only the expansion seat selector for AppSumo customers and uses it at checkout', async () => {
    const user = userEvent.setup();
    const expansion = {
      id: 'exp-m',
      name: 'Expansion',
      plan_key: 'business_appsumo_expansion' as const,
      billing_type: 'month' as const,
      price: 6,
    };
    render(
      <PerUserUpgradePlans data={data({ plans: [...plans, expansion], has_ltd_codes: true })} />
    );

    expect(screen.getAllByRole('spinbutton')).toHaveLength(1);
    expect(screen.queryByText(/seatsHelp/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /increaseUsers/ }));
    await user.click(screen.getByText('select'));
    await waitFor(() =>
      expect(upgradeToPaidPlan).toHaveBeenCalledWith('exp-m', 'per_user', 2, false)
    );
  });

  it('reports a failed checkout without throwing', async () => {
    const user = userEvent.setup();
    upgradeToPaidPlan.mockResolvedValue({ done: false, message: 'nope' });
    render(<PerUserUpgradePlans data={data()} />);

    await user.click(screen.getAllByText('select')[0]);

    await waitFor(() => expect(upgradeToPaidPlan).toHaveBeenCalled());
    expect(openPaddleBillingCheckout).not.toHaveBeenCalled();
  });
});

describe('UpgradePlansSwitch', () => {
  beforeEach(() => vi.stubEnv('VITE_LTD_UPGRADE_PATH_V2', 'false'));
  afterEach(() => vi.unstubAllEnvs());

  it.each([true, false])('withholds incremental seats for the whole-team offer (regional=%s)', async regionalPlans => {
    vi.stubEnv('VITE_LTD_UPGRADE_PATH_V2', 'true');
    const expansion: IPerUserPlansResponse['plans'][number] = {
      id: 'exp-m', name: 'Expansion', plan_key: 'business_appsumo_expansion', billing_type: 'month', price: 6,
    };
    getPerUserPlans.mockResolvedValue({ done: true, body: data({ plans: [...plans, expansion], has_ltd_codes: true }) });
    render(<UpgradePlansSwitch regionalPlans={regionalPlans} />);
    expect(await screen.findByText(/offerUnavailable/)).toBeTruthy();
    expect(screen.queryByText('select')).toBeNull();
    expect(screen.queryByText('legacy-upgrade-plans')).toBeNull();
    expect(upgradeToPaidPlan).not.toHaveBeenCalled();
  });

  it('requires a successful catalog lookup before showing checkout and allows retry', async () => {
    vi.stubEnv('VITE_LTD_UPGRADE_PATH_V2', 'true');
    getPerUserPlans.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ done: true, body: data() });
    render(<UpgradePlansSwitch />);
    await userEvent.click(await screen.findByRole('button', { name: /retryOffer/ }));
    expect(await screen.findByText('title')).toBeTruthy();
  });

  it('shows the per-user plans once any are active', async () => {
    getPerUserPlans.mockResolvedValue({ done: true, body: data() });
    render(<UpgradePlansSwitch />);
    expect(await screen.findByText('title')).toBeTruthy();
    expect(screen.queryByText('legacy-upgrade-plans')).toBeNull();
  });

  it('keeps the legacy plans while none are active', async () => {
    getPerUserPlans.mockResolvedValue({ done: true, body: data({ plans: [] }) });
    render(<UpgradePlansSwitch />);
    expect(await screen.findByText('legacy-upgrade-plans')).toBeTruthy();
  });

  it('falls back to the legacy plans if the per-user plans cannot be loaded', async () => {
    getPerUserPlans.mockRejectedValue(new Error('network'));
    render(<UpgradePlansSwitch />);
    expect(await screen.findByText('legacy-upgrade-plans')).toBeTruthy();
  });
});
