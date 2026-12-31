import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// The guard with the real query: the other guard tests replace it, so they cannot show its first render.
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({
    isAuthenticated: true,
    isAdmin: false,
    isFreePlan: false,
    location: { pathname: '/worklenz/client-portal/inbox' },
  }),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({ getCurrentSession: () => ({ team_id: 'team-1', is_guest: false }) }),
}));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/api/api-client', () => ({
  default: {},
  ensureCsrfToken: vi.fn(async () => 'token'),
  getCsrfToken: () => 'token',
  refreshCsrfToken: vi.fn(async () => 'token'),
}));
vi.mock('@/components/suspense-fallback/suspense-fallback', () => ({
  SuspenseFallback: () => <div>loading</div>,
}));

import { clientPortalApi } from '@/api/client-portal/client-portal-api';
import { portalAccessApi } from '@/api/client-portal/portal-access-api';
import { ClientPortalStaffGuard } from './ClientPortalStaffGuard';

const MINUTE = 60_000;
const answer = (access: 'account_owner' | 'none') => ({
  done: true,
  title: '',
  message: '',
  body: { access },
});
const fetchMock = vi.fn();

/** Opens a portal page when the last answer was "none", this many minutes ago. */
const openAfter = async (minutes: number) => {
  const store = configureStore({
    reducer: { [clientPortalApi.reducerPath]: clientPortalApi.reducer },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now - minutes * MINUTE);
  await store.dispatch(
    portalAccessApi.util.upsertQueryData('getPortalStaffAccess', 'team-1', answer('none') as never)
  );
  clock.mockRestore();
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/worklenz/client-portal/inbox']}>
        <Routes>
          <Route path="/worklenz/unauthorized" element={<div>unauthorized</div>} />
          <Route
            path="*"
            element={
              <ClientPortalStaffGuard>
                <div>portal page</div>
              </ClientPortalStaffGuard>
            }
          />
        </Routes>
      </MemoryRouter>
    </Provider>
  );
};

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const reply = (access: 'account_owner' | 'none') =>
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify(answer(access)), {
        headers: { 'Content-Type': 'application/json' },
      })
  );

it('asks again before refusing on an old answer', async () => {
  reply('account_owner');
  await openAfter(6);
  expect(screen.getByText('loading')).toBeInTheDocument();
  expect(await screen.findByText('portal page')).toBeInTheDocument();
});

it('refuses once the new answer is still no', async () => {
  reply('none');
  await openAfter(6);
  expect(await screen.findByText('unauthorized')).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it('does not wait forever when asking again fails', async () => {
  fetchMock.mockRejectedValue(new TypeError('offline'));
  await openAfter(6);
  expect(await screen.findByText('unauthorized')).toBeInTheDocument();
});

it('refuses at once on a recent answer', async () => {
  await openAfter(1);
  expect(screen.getByText('unauthorized')).toBeInTheDocument();
  expect(fetchMock).not.toHaveBeenCalled();
});
