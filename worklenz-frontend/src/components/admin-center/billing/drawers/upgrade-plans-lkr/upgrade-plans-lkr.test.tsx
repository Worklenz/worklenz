import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import UpgradePlansLKR from './upgrade-plans-lkr';

let session: ILocalSession;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => session }) }));
vi.mock('@/hooks/useAppDispatch', () => ({ useAppDispatch: () => vi.fn() }));
vi.mock('@/hooks/useAppSelector', () => ({ useAppSelector: () => 'light' }));
vi.mock('@features/admin-center/admin-center.slice', () => ({}));
vi.mock('@/features/auth/authSlice', () => ({}));
vi.mock('@/features/user/userSlice', () => ({}));
vi.mock('@/api/admin-center/admin-center.api.service', () => ({}));
vi.mock('@/api/auth/auth.api.service', () => ({}));
vi.mock('@/api/admin-center/billing.api.service', () => ({
  billingApiService: { getLkrPricing: async () => ({ done: true, body: {} }) },
}));

describe('LKR Free plan action', () => {
  it.each([0, 1])('respects %i valid codes during a Business trial', async count => {
    session = { subscription_type: 'BUSINESS_TRIAL', redeemed_codes_count: count };
    render(<UpgradePlansLKR />);
    await waitFor(() => expect(screen.queryByText('loadingPricing')).toBeNull());
    const action = screen.queryByRole('button', { name: 'switchToFreePlan' });
    if (count) expect(action).toBeNull();
    else expect(action).toBeInTheDocument();
  });
});
