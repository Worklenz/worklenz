import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter, AxiosResponse } from 'axios';
import { configureStore } from '@reduxjs/toolkit';
import { clientPortalAPI } from '@/services/api';
import { clientPortalApi } from '@/store/api';
import authReducer, { refreshToken, setAuthSession } from '@/store/slices/authSlice';
import { TokenManager } from '@/utils/tokenManager';
import { STEP_UP_REQUIRED_EVENT } from '@/utils/stepUp';
import { SESSION_ENDED_EVENT } from '@/utils/sessionEnded';
import { ACCESS_REMOVED_EVENT } from '@/utils/accessRemoved';

const getAxiosInstance = () => (clientPortalAPI as unknown as { api: { defaults: { adapter: AxiosAdapter } } }).api;

describe('axios auth interceptor & session policy', () => {
  let originalAdapter: AxiosAdapter;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    originalAdapter = getAxiosInstance().defaults.adapter;
    TokenManager.setToken('valid-token', new Date(Date.now() + 10 * 86_400_000).toISOString());
    clientPortalAPI.setToken('valid-token');
  });

  afterEach(() => {
    getAxiosInstance().defaults.adapter = originalAdapter;
    vi.restoreAllMocks();
  });

  it('does not refresh and raises STEP_UP_REQUIRED on 403 STEP_UP_REQUIRED', async () => {
    const stepUpListener = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);
    const urls: string[] = [];

    getAxiosInstance().defaults.adapter = async (config) => {
      urls.push(config.url ?? '');
      const response: AxiosResponse = {
        data: { done: false, body: { code: 'STEP_UP_REQUIRED' }, message: 'Step up' },
        status: 403,
        statusText: 'Forbidden',
        headers: {},
        config,
      };
      throw Object.assign(new Error('403'), { response, config });
    };

    await expect(clientPortalAPI.payInvoice('inv-1', { notes: 'paid' })).rejects.toBeTruthy();
    expect(urls).toEqual(['/invoices/inv-1/pay']);
    expect(stepUpListener).toHaveBeenCalledTimes(1);
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);
  });

  it('does not refresh and raises SESSION_ENDED (not ACCESS_REMOVED) on 401 SESSION_ENDED', async () => {
    const sessionEnded = vi.fn();
    const accessRemoved = vi.fn();
    window.addEventListener(SESSION_ENDED_EVENT, sessionEnded);
    window.addEventListener(ACCESS_REMOVED_EVENT, accessRemoved);
    const urls: string[] = [];

    getAxiosInstance().defaults.adapter = async (config) => {
      urls.push(config.url ?? '');
      const response: AxiosResponse = {
        data: { done: false, body: { code: 'SESSION_ENDED' }, message: 'Session ended' },
        status: 401,
        statusText: 'Unauthorized',
        headers: {},
        config,
      };
      throw Object.assign(new Error('401'), { response, config });
    };

    await expect(clientPortalAPI.getCurrentUser()).rejects.toBeTruthy();
    expect(urls).toEqual(['/profile']);
    expect(sessionEnded).toHaveBeenCalledTimes(1);
    expect(accessRemoved).not.toHaveBeenCalled();
    expect(TokenManager.getToken()).toBeNull();
    window.removeEventListener(SESSION_ENDED_EVENT, sessionEnded);
    window.removeEventListener(ACCESS_REMOVED_EVENT, accessRemoved);
  });

  it.each([
    ['a normal request', () => clientPortalAPI.getCurrentUser(), 401, 'SESSION_ENDED'],
    ['a normal request', () => clientPortalAPI.getCurrentUser(), 403, 'ACCESS_REVOKED'],
    ['the page-load check', () => clientPortalAPI.validateTokenForInit(), 401, 'SESSION_ENDED'],
    ['the page-load check', () => clientPortalAPI.validateTokenForInit(), 403, 'ACCESS_REVOKED'],
  ])('leaves a newer session alone when %s of the old one is refused', async (_name, send, status, code) => {
    const signedOut = vi.fn();
    window.addEventListener(SESSION_ENDED_EVENT, signedOut);
    window.addEventListener(ACCESS_REMOVED_EVENT, signedOut);
    getAxiosInstance().defaults.adapter = async config => {
      clientPortalAPI.setToken('newer-token'); // signed in again while this was on its way
      const response = { data: { done: false, body: { code } }, status, statusText: '', headers: {}, config } as AxiosResponse;
      throw Object.assign(new Error(String(status)), { response, config });
    };

    await send().catch(() => undefined);
    expect(signedOut).not.toHaveBeenCalled();
    expect(TokenManager.getToken()).toBe('newer-token');
    window.removeEventListener(SESSION_ENDED_EVENT, signedOut);
    window.removeEventListener(ACCESS_REMOVED_EVENT, signedOut);
  });

  it.each([
    [401, 'SESSION_ENDED'],
    [403, 'ACCESS_REVOKED'],
  ])('leaves a newer session alone when a page query of the old one is refused with %s %s', async (status, code) => {
    const signedOut = vi.fn();
    window.addEventListener(SESSION_ENDED_EVENT, signedOut);
    window.addEventListener(ACCESS_REMOVED_EVENT, signedOut);
    const store = configureStore({
      reducer: { [clientPortalApi.reducerPath]: clientPortalApi.reducer },
      middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
    });
    let replaceSession = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (replaceSession) clientPortalAPI.setToken('newer-token');
      return new Response(JSON.stringify({ done: false, body: { code } }), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    await store.dispatch(clientPortalApi.endpoints.getInvoices.initiate({ page: 1 }));
    expect(signedOut).not.toHaveBeenCalled();
    expect(TokenManager.getToken()).toBe('newer-token');

    // The same refusal of the current session still signs out.
    replaceSession = false;
    await store.dispatch(clientPortalApi.endpoints.getInvoices.initiate({ page: 2 }));
    expect(signedOut).toHaveBeenCalledTimes(1);
    expect(TokenManager.getToken()).toBeNull();
    window.removeEventListener(SESSION_ENDED_EVENT, signedOut);
    window.removeEventListener(ACCESS_REMOVED_EVENT, signedOut);
  });

  describe('silent refresh', () => {
    const expiresAt = new Date(Date.now() + 20 * 86_400_000).toISOString();
    const flush = () => new Promise(resolve => setTimeout(resolve, 0));
    let refreshes: { succeed: (token: string) => void; refuse: (status: number) => void }[];
    let retriedWith: string[];

    beforeEach(() => {
      refreshes = [];
      retriedWith = [];
      getAxiosInstance().defaults.adapter = config => {
        const reply = (status: number, body: unknown) =>
          ({ data: { done: status === 200, body }, status, statusText: '', headers: {}, config }) as AxiosResponse;
        const refusal = (status: number) =>
          Object.assign(new Error(String(status)), { response: reply(status, null), config });
        if (config.url === '/auth/refresh') {
          return new Promise((resolve, reject) => {
            refreshes.push({
              succeed: token => resolve(reply(200, { token, expiresAt })),
              refuse: status => reject(refusal(status)),
            });
          });
        }
        const sent = String(config.headers?.['x-client-token'] ?? '');
        if (sent === 'valid-token') return Promise.reject(refusal(401));
        retriedWith.push(sent);
        return Promise.resolve(reply(200, { id: 'u1' }));
      };
    });

    it('refreshes once for requests refused together and resends them with the new token', async () => {
      const both = Promise.all([clientPortalAPI.getCurrentUser(), clientPortalAPI.getOrganizations()]);
      await flush();
      expect(refreshes).toHaveLength(1);
      refreshes[0].succeed('refreshed-token');
      await both;
      expect(retriedWith).toEqual(['refreshed-token', 'refreshed-token']);
      expect(clientPortalAPI.getToken()).toBe('refreshed-token');
      expect(TokenManager.getToken()).toBe('refreshed-token');
      expect(TokenManager.getTokenExpiry()).toBe(expiresAt);
    });

    it.each([
      ['succeeds', () => refreshes[0].succeed('refreshed-token')],
      ['is refused', () => refreshes[0].refuse(401)],
    ])('leaves a newer session alone when the refresh of the old one %s', async (_name, finish) => {
      const newerExpiry = new Date(Date.now() + 30 * 86_400_000).toISOString();
      const request = clientPortalAPI.getCurrentUser().catch(error => error);
      await flush();
      clientPortalAPI.setToken('newer-token');
      TokenManager.setToken('newer-token', newerExpiry);
      finish();

      await expect(request).resolves.toMatchObject({ response: { status: 401 } });
      expect(retriedWith).toEqual([]);
      expect(clientPortalAPI.getToken()).toBe('newer-token');
      expect(TokenManager.getToken()).toBe('newer-token');
      expect(TokenManager.getTokenExpiry()).toBe(newerExpiry);
    });

    it('does not sign back in when another tab signed out during the refresh', async () => {
      const request = clientPortalAPI.getCurrentUser().catch(error => error);
      await flush();
      TokenManager.clearToken();
      refreshes[0].succeed('refreshed-token');

      await expect(request).resolves.toMatchObject({ response: { status: 401 } });
      expect(TokenManager.getToken()).toBeNull();
      expect(clientPortalAPI.getToken()).toBeNull();
    });

    it('signs out when the refresh of the current session is refused', async () => {
      const request = clientPortalAPI.getCurrentUser().catch(error => error);
      await flush();
      refreshes[0].refuse(401);
      await request;
      expect(TokenManager.getToken()).toBeNull();
    });
  });

  it('does not refresh on 403 BILLING_FORBIDDEN', async () => {
    const urls: string[] = [];
    getAxiosInstance().defaults.adapter = async (config) => {
      urls.push(config.url ?? '');
      const response: AxiosResponse = {
        data: { done: false, body: { code: 'BILLING_FORBIDDEN' }, message: 'No billing' },
        status: 403,
        statusText: 'Forbidden',
        headers: {},
        config,
      };
      throw Object.assign(new Error('403'), { response, config });
    };

    await expect(clientPortalAPI.getInvoices()).rejects.toBeTruthy();
    expect(urls).toEqual(['/invoices']);
  });

  it('calls POST /auth/logout before clearing the token, and still clears on error', async () => {
    let tokenDuringLogout: string | null = null;
    getAxiosInstance().defaults.adapter = async (config) => {
      if (config.url === '/auth/logout') {
        tokenDuringLogout = String(config.headers?.['x-client-token'] ?? '');
        throw new Error('Network error');
      }
      throw new Error('Unexpected call');
    };

    await clientPortalAPI.logout();
    expect(tokenDuringLogout).toBe('valid-token');
    expect(TokenManager.getToken()).toBeNull();
  });

  it('does not sign out when refreshToken fails with a network error or 5xx while token is still valid', async () => {
    const futureExpiry = new Date(Date.now() + 10 * 86_400_000).toISOString();
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(
      setAuthSession({
        token: 'still-valid',
        expiresAt: futureExpiry,
        user: {
          id: 'u1',
          email: 'a@b.com',
          name: 'Alex',
          organizationId: 'org-1',
          permissions: [],
          role: 'admin',
        },
      })
    );

    vi.spyOn(clientPortalAPI, 'refreshToken').mockRejectedValueOnce(new Error('Offline'));
    await store.dispatch(refreshToken());
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(TokenManager.getToken()).toBe('still-valid');

    vi.spyOn(clientPortalAPI, 'refreshToken').mockRejectedValueOnce({ response: { status: 503 } });
    await store.dispatch(refreshToken());
    expect(store.getState().auth.isAuthenticated).toBe(true);

    vi.spyOn(clientPortalAPI, 'refreshToken').mockRejectedValueOnce({ response: { status: 401 } });
    await store.dispatch(refreshToken());
    expect(store.getState().auth.isAuthenticated).toBe(false);
    expect(TokenManager.getToken()).toBeNull();
  });

  it('does not clear a newer token when a stale logout request finishes or returns SESSION_ENDED', async () => {
    const newExpiry = new Date(Date.now() + 30 * 86_400_000).toISOString();
    let rejectLogout!: (err: unknown) => void;
    let markStarted!: () => void;
    const started = new Promise<void>(res => { markStarted = res; });
    getAxiosInstance().defaults.adapter = (config) => {
      if (config.url === '/auth/logout') {
        markStarted();
        return new Promise((_, reject) => {
          rejectLogout = reject;
        });
      }
      throw new Error('Unexpected call');
    };

    const logoutPromise = clientPortalAPI.logout();
    await started;
    // Simulate a new session starting before the old logout completes.
    clientPortalAPI.setToken('new-session-token');
    TokenManager.setToken('new-session-token', newExpiry);

    rejectLogout({
      response: { status: 401, data: { done: false, body: { code: 'SESSION_ENDED' }, message: 'Session ended' } },
      config: { url: '/auth/logout', headers: { 'x-client-token': 'valid-token' } },
    });
    await logoutPromise;

    expect(clientPortalAPI.getToken()).toBe('new-session-token');
    expect(TokenManager.getToken()).toBe('new-session-token');
    expect(TokenManager.getTokenExpiry()).toBe(newExpiry);
  });

  it('raises STEP_UP_REQUIRED and does not refresh when uploadFile gets 403 STEP_UP_REQUIRED', async () => {
    const stepUpListener = vi.fn();
    window.addEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);
    const urls: string[] = [];

    getAxiosInstance().defaults.adapter = async (config) => {
      urls.push(config.url ?? '');
      const response: AxiosResponse = {
        data: { done: false, body: { code: 'STEP_UP_REQUIRED' }, message: 'Step up' },
        status: 403,
        statusText: 'Forbidden',
        headers: {},
        config,
      };
      throw Object.assign(new Error('403'), { response, config });
    };

    const file = new File(['proof'], 'receipt.pdf', { type: 'application/pdf' });
    await expect(clientPortalAPI.uploadFile(file, 'payment_proof')).rejects.toBeTruthy();
    expect(urls).toEqual(['/upload']);
    expect(stepUpListener).toHaveBeenCalledTimes(1);
    window.removeEventListener(STEP_UP_REQUIRED_EVENT, stepUpListener);
  });
});
