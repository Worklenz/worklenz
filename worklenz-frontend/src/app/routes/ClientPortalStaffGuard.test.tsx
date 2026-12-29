import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const state = vi.hoisted(() => ({
  isAuthenticated: true,
  isAdmin: false,
  isFreePlan: false,
  session: { team_id: 'team-1', is_guest: false } as Record<string, unknown>,
  hasFeature: true,
  query: { currentData: undefined as unknown, isError: false, isFetching: false, refetch: vi.fn() },
  queryArgs: vi.fn(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string }) => options?.defaultValue,
  }),
}));
vi.mock('@/hooks/useAuthStatus', async () => {
  const { useLocation } = await import('react-router-dom');
  return {
    useAuthStatus: () => ({
      isAuthenticated: state.isAuthenticated,
      isAdmin: state.isAdmin,
      isFreePlan: state.isFreePlan,
      location: useLocation(),
    }),
  };
});
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => state.session }),
}));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => state.hasFeature }));
vi.mock('@/api/client-portal/portal-access-api', () => ({
  useGetPortalStaffAccessQuery: (teamId: string, options: { skip: boolean }) => {
    state.queryArgs(teamId, options.skip);
    return { fulfilledTimeStamp: Date.now(), ...state.query };
  },
}));
vi.mock('@/components/suspense-fallback/suspense-fallback', () => ({
  SuspenseFallback: () => <div>loading</div>,
}));

import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import { ClientPortalStaffGuard } from './ClientPortalStaffGuard';

const Page = () => <div>{useIsPortalAdmin() ? 'admin page' : 'owner page'}</div>;

const open = (path: string) =>
  render(
    <MemoryRouter initialEntries={[`/worklenz/client-portal/${path}`]}>
      <Routes>
        <Route path="/worklenz/unauthorized" element={<div>unauthorized</div>} />
        <Route path="/auth" element={<div>sign in</div>} />
        <Route
          path="/worklenz/client-portal/clients"
          element={
            <ClientPortalStaffGuard>
              <div>client list</div>
            </ClientPortalStaffGuard>
          }
        />
        <Route
          path="*"
          element={
            <ClientPortalStaffGuard>
              <Page />
            </ClientPortalStaffGuard>
          }
        />
      </Routes>
    </MemoryRouter>
  );

const answer = (access: string) => ({ body: { access } });
const ADMIN_ONLY = [
  'overview',
  'settings',
  'quotes',
  'quotes/create',
  'quotes/q-1',
  'invoices',
  'invoices/i-1/edit',
  'clients/manage',
];

beforeEach(() => {
  state.isAuthenticated = true;
  state.isAdmin = false;
  state.isFreePlan = false;
  state.hasFeature = true;
  state.session = { team_id: 'team-1', is_guest: false };
  state.query = { currentData: undefined, isError: false, isFetching: false, refetch: vi.fn() };
  state.queryArgs.mockClear();
});

describe('ClientPortalStaffGuard', () => {
  it.each([...ADMIN_ONLY, 'inbox'])('lets an admin open %s without a lookup', path => {
    state.isAdmin = true;
    open(path);
    expect(screen.getByText('admin page')).toBeInTheDocument();
    expect(state.queryArgs).toHaveBeenLastCalledWith('team-1', true);
  });

  it.each([
    'clients/c-1',
    'inbox',
    'projects/p-1',
    'approvals',
    'change-requests',
    'audit-log',
    'preview',
  ])('lets an account owner open %s', path => {
    state.query.currentData = answer('account_owner');
    open(path);
    expect(screen.getByText('owner page')).toBeInTheDocument();
  });

  it.each(ADMIN_ONLY)('sends an account owner from %s to the client list', path => {
    state.query.currentData = answer('account_owner');
    open(path);
    expect(screen.getByText('client list')).toBeInTheDocument();
  });

  it('refuses a member who is no account owner', () => {
    state.query.currentData = answer('none');
    open('clients');
    expect(screen.getByText('unauthorized')).toBeInTheDocument();
  });

  it.each([
    ['a guest', () => (state.session = { team_id: 'team-1', is_guest: true })],
    ['a free plan', () => (state.isFreePlan = true)],
    ['a plan without the portal', () => (state.hasFeature = false)],
  ])('refuses %s without a lookup', (_name, arrange) => {
    arrange();
    state.query.currentData = answer('account_owner');
    open('clients');
    expect(screen.getByText('unauthorized')).toBeInTheDocument();
    expect(state.queryArgs).toHaveBeenLastCalledWith('team-1', true);
  });

  it('waits for the answer, and offers a retry when it fails', async () => {
    const first = open('inbox');
    expect(screen.getByText('loading')).toBeInTheDocument();
    first.unmount();

    state.query.isError = true;
    open('inbox');
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.query.refetch).toHaveBeenCalled();
  });

  it('waits for a newer answer instead of refusing on an earlier one', () => {
    state.query.currentData = answer('none');
    state.query.isFetching = true;
    open('inbox');
    expect(screen.getByText('loading')).toBeInTheDocument();
  });

  it('sends a signed-out visitor to sign in', () => {
    state.isAuthenticated = false;
    open('inbox');
    expect(screen.getByText('sign in')).toBeInTheDocument();
  });
});
