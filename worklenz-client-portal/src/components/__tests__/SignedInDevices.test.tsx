import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import { ConfigProvider } from 'antd';
import AntdApp from 'antd/es/app';
import { clientPortalApi } from '@/store/api';
import authReducer from '@/store/slices/authSlice';
import uiReducer from '@/store/slices/uiSlice';
import { LocationProbe } from '@/test/LocationProbe';
import { renderPortal } from '@/test/renderPortal';
import AccountPage from '@/pages/v2/AccountPage';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';

const renderDevicesWithFetch = (fetchImpl: typeof fetch) => {
  vi.stubGlobal('fetch', fetchImpl);
  const i18n = i18next.createInstance();
  void i18n.init({ lng: 'en', fallbackLng: false, resources: {}, interpolation: { escapeValue: false }, returnEmptyString: false });
  const initialAuth = authReducer(undefined, { type: '@@init' });
  const store = configureStore({
    preloadedState: {
      auth: {
        ...initialAuth,
        isAuthenticated: true,
        isLoading: false,
        token: 'tok-1',
        user: { id: 'u-alex', email: 'alex@example.com', name: 'Alex', organizationId: 'org-1', permissions: [], role: 'admin' as const },
      },
    },
    reducer: { [clientPortalApi.reducerPath]: clientPortalApi.reducer, auth: authReducer, ui: uiReducer },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });
  render(
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <ConfigProvider>
          <AntdApp>
            <MemoryRouter initialEntries={['/account/devices']}>
              <Routes>
                <Route path="/account/:tab?" element={<AccountPage />} />
                <Route path="*" element={<div />} />
              </Routes>
              <LocationProbe />
            </MemoryRouter>
          </AntdApp>
        </ConfigProvider>
      </I18nextProvider>
    </Provider>
  );
  return { store };
};

describe('SignedInDevices (AccountPage)', () => {
  it('lists devices with sign-in method and "This device" marker, and signs out another device', async () => {
    renderPortal(<AccountPage />, { path: '/account/:tab?', route: '/account/devices' });

    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();
    expect(screen.getByText('Safari on iPhone')).toBeInTheDocument();
    expect(screen.getByText('Email code')).toBeInTheDocument();
    expect(screen.getByText('Shared link')).toBeInTheDocument();
    expect(screen.getByText('This device')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out Safari on iPhone' }));
    const confirmButtons = await screen.findAllByRole('button', { name: 'Sign out' });
    await userEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(screen.queryByText('Safari on iPhone')).not.toBeInTheDocument());
    expect(screen.getByText('Chrome on Linux')).toBeInTheDocument();
  });

  it('signs out all devices and returns to sign-in', async () => {
    const { store } = renderPortal(<AccountPage />, { path: '/account/:tab?', route: '/account/devices' });
    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Sign out all devices' }));
    const confirmButtons = await screen.findAllByRole('button', { name: 'Sign out all devices' });
    await userEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/auth/login'));
    expect(store.getState().auth.isAuthenticated).toBe(false);
  });

  it('raises STEP_UP_REQUIRED when a link session tries to sign out another device', async () => {
    const stepUpListener = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);

    // Directly test DELETE /sessions/sess-mobile in a link session through the real RTK baseQuery.
    const { store } = renderPortal(<AccountPage />, {
      path: '/account/:tab?',
      route: '/account/devices',
      scenario: { authMethod: 'link' },
    });
    expect(await screen.findByText('Chrome on Linux')).toBeInTheDocument();
    // A link session only sees itself in GET /sessions.
    expect(screen.queryByText('Safari on iPhone')).not.toBeInTheDocument();

    const { clientPortalV2Api } = await import('@/store/api-v2');
    await store.dispatch(clientPortalV2Api.endpoints.deleteSession.initiate('sess-mobile'));
    expect(stepUpListener).toHaveBeenCalledTimes(1);
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);
  });

  it('shows "Sign out all devices" when the session list loaded empty, and signs out after confirmation', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (url.endsWith('/sessions') && method === 'GET') {
        return new Response(JSON.stringify({ done: true, body: { sessions: [] }, message: null }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/sessions') && method === 'DELETE') {
        return new Response(JSON.stringify({ done: true, body: null, message: 'All sessions ended' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ done: true, body: {}, message: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const { store } = renderDevicesWithFetch(fetchMock);
    expect(await screen.findByText('No active devices found.')).toBeInTheDocument();
    const signOutAllButton = screen.getByRole('button', { name: 'Sign out all devices' });
    expect(signOutAllButton).toBeInTheDocument();

    await userEvent.click(signOutAllButton);
    const confirmButtons = await screen.findAllByRole('button', { name: 'Sign out all devices' });
    await userEvent.click(confirmButtons[confirmButtons.length - 1]);

    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/auth/login'));
    expect(store.getState().auth.isAuthenticated).toBe(false);
    vi.unstubAllGlobals();
  });

  it('hides "Sign out all devices" while loading and after a load error', async () => {
    let resolveFetch!: (response: Response) => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      if (url.endsWith('/sessions') && method === 'GET') {
        return new Promise<Response>(resolve => {
          resolveFetch = resolve;
        });
      }
      return new Response(JSON.stringify({ done: true, body: {}, message: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    renderDevicesWithFetch(fetchMock);
    expect(await screen.findByText(/Devices stay signed in/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out all devices' })).not.toBeInTheDocument();

    resolveFetch(
      new Response(JSON.stringify({ done: false, body: null, message: 'Server error' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    expect(await screen.findByText('Could not load signed-in devices.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out all devices' })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
