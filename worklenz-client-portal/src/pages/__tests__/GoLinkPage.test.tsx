import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import { clientPortalApi } from '@/store/api';
import authReducer, { initializeAuth, logoutUser } from '@/store/slices/authSlice';
import uiReducer from '@/store/slices/uiSlice';
import { peekReturnOrganization, peekReturnTo } from '@/utils/returnTo';
import { LocationProbe } from '@/test/LocationProbe';

const api = vi.hoisted(() => ({
  inspectLink: vi.fn(),
  consumeLink: vi.fn(),
  validateTokenForInit: vi.fn(),
  setToken: vi.fn(),
  clearToken: vi.fn(),
  logout: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/services/api', () => ({ default: api, clientPortalAPI: api }));

import GoLinkPage from '../GoLinkPage';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', fallbackLng: false, resources: {}, interpolation: { escapeValue: false }, returnEmptyString: false });

const renderGo = ({ authenticated = false, strict = false } = {}) => {
  const initialAuth = authReducer(undefined, { type: '@@init' });
  const store = configureStore({
    preloadedState: {
      auth: authenticated
        ? {
            ...initialAuth,
            isAuthenticated: true,
            isLoading: false,
            token: 'old-token',
            user: {
              id: 'u-old',
              email: 'old@example.com',
              name: 'Old User',
              organizationId: 'org-1',
              permissions: [],
              role: 'member' as const,
            },
          }
        : { ...initialAuth, isAuthenticated: false, isLoading: false },
    },
    reducer: {
      [clientPortalApi.reducerPath]: clientPortalApi.reducer,
      auth: authReducer,
      ui: uiReducer,
    },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });

  const tree = (
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <ConfigProvider>
          <MemoryRouter initialEntries={['/go']}>
            <Routes>
              <Route path="/go" element={<GoLinkPage />} />
              <Route path="/auth/login" element={<div>sign-in</div>} />
              <Route path="/approvals/:id" element={<div>approval destination</div>} />
              <Route path="/projects/:projectId/discussions" element={<div>thread destination</div>} />
              <Route path="/dashboard" element={<div>dashboard destination</div>} />
            </Routes>
            <LocationProbe />
          </MemoryRouter>
        </ConfigProvider>
      </I18nextProvider>
    </Provider>
  );

  const view = render(strict ? <React.StrictMode>{tree}</React.StrictMode> : tree);
  return { ...view, store };
};

describe('GoLinkPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/go#secret-share-token');
  });

  it('clears the fragment immediately, never stores the token, survives StrictMode, and only consumes on tap', async () => {
    api.inspectLink.mockResolvedValue({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Alex',
        workspaceName: 'Ceydigital',
        targetType: 'approval',
        targetId: 'ap123',
        targetProjectId: 'p1',
      },
    });
    api.consumeLink.mockResolvedValue({
      done: true,
      body: {
        token: 'new-link-token',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        user: {
          id: 'u-alex',
          email: 'alex@brandbase.com',
          name: 'Alex Chen',
          organizationId: 'org-1',
          permissions: [],
          role: 'admin',
          authMethod: 'link',
        },
        targetType: 'approval',
        targetId: 'ap123',
        targetProjectId: 'p1',
      },
    });

    const { store } = renderGo({ strict: true, authenticated: true });

    expect(window.location.hash).toBe('');
    expect(await screen.findByText('Shared from Ceydigital')).toBeInTheDocument();
    expect(screen.getByText(/30 days/)).toBeInTheDocument();
    expect(api.inspectLink).toHaveBeenCalledTimes(1);
    expect(api.inspectLink).toHaveBeenCalledWith('secret-share-token');
    expect(api.consumeLink).not.toHaveBeenCalled();

    // Never persisted to browser storage.
    expect(JSON.stringify(localStorage)).not.toContain('secret-share-token');
    expect(JSON.stringify(sessionStorage)).not.toContain('secret-share-token');

    const continueBtn = screen.getByRole('button', { name: 'Continue as Alex' });
    await userEvent.dblClick(continueBtn);

    await waitFor(() => expect(api.consumeLink).toHaveBeenCalledTimes(1));
    expect(api.consumeLink).toHaveBeenCalledWith('secret-share-token');
    expect(api.setToken).toHaveBeenCalledWith('new-link-token');
    expect(store.getState().auth.user?.id).toBe('u-alex');
    expect(await screen.findByText('approval destination')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/approvals/ap123');
  });

  it('routes thread targets to /projects/:projectId/discussions?thread=:id', async () => {
    api.inspectLink.mockResolvedValue({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Jamie',
        workspaceName: 'Ceydigital',
        targetType: 'thread',
        targetId: 'th9',
        targetProjectId: 'p1',
      },
    });
    api.consumeLink.mockResolvedValue({
      done: true,
      body: {
        token: 'link-token-jamie',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        user: {
          id: 'u-jamie',
          email: 'jamie@brandbase.com',
          name: 'Jamie Wu',
          organizationId: 'org-1',
          permissions: [],
          role: 'member',
        },
        targetType: 'thread',
        targetId: 'th9',
        targetProjectId: 'p1',
      },
    });

    renderGo();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue as Jamie' }));
    expect(await screen.findByText('thread destination')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/projects/p1/discussions?thread=th9');
  });

  it('handles sign_in_required by saving the target and organization and going to sign-in', async () => {
    api.inspectLink.mockResolvedValue({
      done: true,
      body: {
        status: 'sign_in_required',
        firstName: 'Taylor',
        workspaceName: 'Ceydigital',
        organizationId: 'org-northwind',
        targetType: 'change_request',
        targetId: 'cr7',
        targetProjectId: 'p1',
      },
    });

    renderGo();
    expect(await screen.findByText('One-time code needed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with email code' }));
    expect(await screen.findByText('sign-in')).toBeInTheDocument();
    expect(peekReturnTo()).toBe('/change-requests/cr7');
    expect(peekReturnOrganization()).toBe('org-northwind');
  });

  it('clears a stale saved organization when inspectLink omits organizationId', async () => {
    sessionStorage.setItem('clientPortalReturnTo', '/invoices/old');
    sessionStorage.setItem('clientPortalReturnOrganizationId', 'org-stale');
    api.inspectLink.mockResolvedValue({
      done: true,
      body: {
        status: 'sign_in_required',
        firstName: 'Taylor',
        workspaceName: 'Ceydigital',
        targetType: 'change_request',
        targetId: 'cr7',
        targetProjectId: 'p1',
      },
    });

    renderGo();
    expect(await screen.findByText('One-time code needed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with email code' }));
    expect(await screen.findByText('sign-in')).toBeInTheDocument();
    expect(peekReturnTo()).toBe('/change-requests/cr7');
    expect(peekReturnOrganization()).toBeNull();
  });

  it('handles expired links and clears returnTo', async () => {
    sessionStorage.setItem('clientPortalReturnTo', '/approvals/old');
    api.inspectLink.mockResolvedValue({
      done: true,
      body: { status: 'expired' },
    });

    renderGo();
    expect(await screen.findByText('This link has expired')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Go to sign in' }));
    expect(await screen.findByText('sign-in')).toBeInTheDocument();
    expect(peekReturnTo()).toBeNull();
  });

  it('shows retry for 429 and network errors', async () => {
    api.inspectLink
      .mockRejectedValueOnce({ response: { status: 429 } })
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({
        done: true,
        body: { status: 'ready', firstName: 'Alex', workspaceName: 'Ceydigital', targetType: null },
      });

    renderGo();
    expect(await screen.findByText('Too many attempts')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Could not open this link')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('button', { name: 'Continue as Alex' })).toBeInTheDocument();
  });

  it('opens a second link in the same tab, where only the fragment changes', async () => {
    api.inspectLink.mockResolvedValueOnce({ done: true, body: { status: 'expired' } });
    renderGo();
    expect(await screen.findByText('This link has expired')).toBeInTheDocument();

    api.inspectLink.mockResolvedValueOnce({
      done: true,
      body: { status: 'ready', firstName: 'Alex', workspaceName: 'Studio', targetType: null, targetId: null, targetProjectId: null },
    });
    window.location.hash = '#second-token';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(await screen.findByRole('button', { name: 'Continue as Alex' })).toBeInTheDocument();
    expect(api.inspectLink).toHaveBeenLastCalledWith('second-token');
    expect(window.location.hash).toBe('');
  });

  it.each(['fails', 'succeeds'])('shows a link opened while another is being used once that attempt %s', async outcome => {
    const ready = (firstName: string) => ({
      done: true,
      body: { status: 'ready', firstName, workspaceName: 'Studio', targetType: null, targetId: null, targetProjectId: null },
    });
    api.inspectLink.mockResolvedValueOnce(ready('Alex')).mockResolvedValueOnce(ready('Sam'));
    let settle!: { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
    api.consumeLink.mockReturnValueOnce(new Promise((resolve, reject) => { settle = { resolve, reject }; }));
    renderGo();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue as Alex' }));

    window.location.hash = '#second-token';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(window.location.hash).toBe('');
    expect(api.inspectLink).toHaveBeenCalledTimes(1);

    if (outcome === 'fails') settle.reject({ response: { status: 500 } });
    else {
      settle.resolve({
        done: true,
        body: {
          token: 'first-session',
          expiresAt: '2030-01-01T00:00:00Z',
          user: { id: 'u-alex', email: 'a@b.co', name: 'Alex', organizationId: 'org-1', permissions: [], role: 'member' },
          targetType: null, targetId: null, targetProjectId: null,
        },
      });
    }
    expect(await screen.findByRole('button', { name: /Continue as Sam$/ })).toBeInTheDocument();
    expect(api.inspectLink).toHaveBeenLastCalledWith('second-token');
    expect(api.consumeLink).toHaveBeenCalledTimes(1);
  });

  it('ignores stale inspection success and error results from a replaced token', async () => {
    let resolveA!: (value: unknown) => void;
    let rejectA!: (reason?: unknown) => void;

    api.inspectLink.mockImplementationOnce(() => new Promise((res, rej) => {
      resolveA = res;
      rejectA = rej;
    }));
    api.inspectLink.mockResolvedValueOnce({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Ben',
        workspaceName: 'Studio B',
        targetType: 'approval',
        targetId: 'ap-b',
        targetProjectId: 'p1',
      },
    });

    renderGo();
    expect(api.inspectLink).toHaveBeenCalledWith('secret-share-token');

    window.location.hash = '#token-b';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(await screen.findByRole('button', { name: 'Continue as Ben' })).toBeInTheDocument();

    resolveA({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Ada',
        workspaceName: 'Studio A',
        targetType: 'approval',
        targetId: 'ap-a',
        targetProjectId: 'p1',
      },
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue as Ben' })).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Continue as Ada' })).not.toBeInTheDocument();

    // Also verify a stale error cannot hide token B.
    let rejectC!: (reason?: unknown) => void;
    api.inspectLink.mockImplementationOnce(() => new Promise((_, rej) => { rejectC = rej; }));
    api.inspectLink.mockResolvedValueOnce({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Cara',
        workspaceName: 'Studio C',
        targetType: null,
        targetId: null,
        targetProjectId: null,
      },
    });

    window.location.hash = '#token-c';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    window.location.hash = '#token-d';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(await screen.findByRole('button', { name: 'Continue as Cara' })).toBeInTheDocument();

    rejectC({ response: { status: 410 } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue as Cara' })).toBeInTheDocument());
    expect(screen.queryByText('This link has expired')).not.toBeInTheDocument();
    void rejectA;
  });

  it('keeps the new session authoritative when Continue is clicked while initializeAuth is pending', async () => {
    localStorage.setItem('clientToken', 'old-a-token');
    localStorage.setItem('clientTokenExpiry', new Date(Date.now() + 86_400_000).toISOString());

    let resolveInit!: (value: unknown) => void;
    api.validateTokenForInit.mockImplementationOnce(
      () => new Promise(res => { resolveInit = res; })
    );
    api.inspectLink.mockResolvedValueOnce({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Ben',
        workspaceName: 'Studio B',
        targetType: 'approval',
        targetId: 'ap-b',
        targetProjectId: 'p1',
      },
    });
    api.consumeLink.mockResolvedValueOnce({
      done: true,
      body: {
        token: 'new-b-token',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        user: {
          id: 'u-ben',
          email: 'ben@example.com',
          name: 'Ben',
          organizationId: 'org-b',
          permissions: [],
          role: 'member',
          authMethod: 'link',
        },
        targetType: 'approval',
        targetId: 'ap-b',
        targetProjectId: 'p1',
      },
    });

    const { store } = renderGo();
    const initPromise = store.dispatch(initializeAuth());

    await userEvent.click(await screen.findByRole('button', { name: 'Continue as Ben' }));
    expect(await screen.findByText('approval destination')).toBeInTheDocument();
    expect(store.getState().auth.token).toBe('new-b-token');
    expect(store.getState().auth.user?.id).toBe('u-ben');

    resolveInit({
      done: true,
      body: {
        id: 'u-old-a',
        email: 'a@example.com',
        name: 'Alice',
        organizationId: 'org-a',
        permissions: [],
        role: 'admin',
      },
    });
    await initPromise;

    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(store.getState().auth.token).toBe('new-b-token');
    expect(store.getState().auth.user?.id).toBe('u-ben');
    expect(store.getState().auth.isLoading).toBe(false);
  });

  it('keeps the new session when Continue consumes a link while an older logoutUser is pending', async () => {
    let resolveLogout!: () => void;
    api.logout.mockImplementationOnce(
      () => new Promise<void>(res => { resolveLogout = res; })
    );
    api.inspectLink.mockResolvedValueOnce({
      done: true,
      body: {
        status: 'ready',
        firstName: 'Ben',
        workspaceName: 'Studio B',
        organizationId: 'org-b',
        targetType: 'approval',
        targetId: 'ap-b',
        targetProjectId: 'p1',
      },
    });
    api.consumeLink.mockResolvedValueOnce({
      done: true,
      body: {
        token: 'new-b-token',
        expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        user: {
          id: 'u-ben',
          email: 'ben@example.com',
          name: 'Ben',
          organizationId: 'org-b',
          permissions: [],
          role: 'member',
          authMethod: 'link',
        },
        targetType: 'approval',
        targetId: 'ap-b',
        targetProjectId: 'p1',
      },
    });

    const { store } = renderGo({ authenticated: true });
    const logoutPromise = store.dispatch(logoutUser());

    await userEvent.click(await screen.findByRole('button', { name: 'Continue as Ben' }));
    expect(await screen.findByText('approval destination')).toBeInTheDocument();

    resolveLogout();
    await logoutPromise;

    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(store.getState().auth.token).toBe('new-b-token');
    expect(store.getState().auth.user?.id).toBe('u-ben');
    expect(store.getState().auth.isLoading).toBe(false);
    expect(localStorage.getItem('clientToken')).toBe('new-b-token');
  });
});
