import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { clientPortalAPI } from '@/services/api';
import authReducer, {
  fetchCurrentUser,
  initializeAuth,
  logoutUser,
  refreshToken,
  setAuthSession,
  switchOrganization,
} from '../authSlice';
import { TokenManager } from '@/utils/tokenManager';
import type { ClientUser } from '@/types';

const createDeferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const userA: ClientUser = {
  id: 'u-a',
  email: 'a@example.com',
  name: 'Alice',
  organizationId: 'org-a',
  permissions: [],
  role: 'admin',
};

const userB: ClientUser = {
  id: 'u-b',
  email: 'b@example.com',
  name: 'Bob',
  organizationId: 'org-b',
  permissions: [],
  role: 'member',
};

const futureExpiry = () => new Date(Date.now() + 10 * 86_400_000).toISOString();

describe('authSlice session ownership guards', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('ignores initializeAuth success from an older session after setAuthSession', async () => {
    localStorage.setItem('clientToken', 'token-a');
    localStorage.setItem('clientTokenExpiry', futureExpiry());

    const pendingInit = createDeferred<{ done: boolean; body: ClientUser; message: string | null }>();
    vi.spyOn(clientPortalAPI, 'validateTokenForInit').mockReturnValue(pendingInit.promise as never);

    const store = configureStore({ reducer: { auth: authReducer } });
    const initPromise = store.dispatch(initializeAuth());

    const expiryB = futureExpiry();
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: expiryB }));

    pendingInit.resolve({ done: true, body: userA, message: null });
    await initPromise;

    const state = store.getState().auth;
    expect(state.isLoading).toBe(false);
    expect(state.isAuthenticated).toBe(true);
    expect(state.token).toBe('token-b');
    expect(state.user?.id).toBe('u-b');
    expect(TokenManager.getToken()).toBe('token-b');
  });

  it('ignores initializeAuth failure from an older session so it cannot clear a newer session', async () => {
    localStorage.setItem('clientToken', 'token-a');
    localStorage.setItem('clientTokenExpiry', futureExpiry());

    const pendingInit = createDeferred<never>();
    vi.spyOn(clientPortalAPI, 'validateTokenForInit').mockReturnValue(pendingInit.promise);

    const store = configureStore({ reducer: { auth: authReducer } });
    const initPromise = store.dispatch(initializeAuth());

    const expiryB = futureExpiry();
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: expiryB }));

    pendingInit.reject({ response: { status: 401 } });
    await initPromise;

    const state = store.getState().auth;
    expect(state.isLoading).toBe(false);
    expect(state.isAuthenticated).toBe(true);
    expect(state.token).toBe('token-b');
    expect(state.user?.id).toBe('u-b');
    expect(TokenManager.getToken()).toBe('token-b');
  });

  it('ignores initializeAuth when localStorage token was replaced externally and still clears isLoading', async () => {
    localStorage.setItem('clientToken', 'token-a');
    localStorage.setItem('clientTokenExpiry', futureExpiry());

    const pendingInit = createDeferred<{ done: boolean; body: ClientUser; message: string | null }>();
    vi.spyOn(clientPortalAPI, 'validateTokenForInit').mockReturnValue(pendingInit.promise as never);

    const store = configureStore({ reducer: { auth: authReducer } });
    const initPromise = store.dispatch(initializeAuth());

    localStorage.setItem('clientToken', 'token-external');
    pendingInit.resolve({ done: true, body: userA, message: null });
    await initPromise;

    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.user).toBeNull();
    expect(localStorage.getItem('clientToken')).toBe('token-external');
  });

  it.each([
    ['a server error', { response: { status: 503 } }],
    ['a rate limit', { response: { status: 429 } }],
    ['a network failure', new Error('Network Error')],
  ])('keeps the stored sign-in when the page-load check hits %s', async (_name, failure) => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));
    const check = vi.spyOn(clientPortalAPI, 'validateTokenForInit').mockRejectedValueOnce(failure);

    await store.dispatch(initializeAuth());
    expect(store.getState().auth.sessionCheckFailed).toBe(true);
    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.token).toBe('token-a');
    expect(TokenManager.getToken()).toBe('token-a');

    check.mockResolvedValueOnce({ done: true, body: userA, message: null } as never);
    await store.dispatch(initializeAuth());
    expect(store.getState().auth.sessionCheckFailed).toBe(false);
    expect(store.getState().auth.isAuthenticated).toBe(true);
  });

  it('clears the stored sign-in when the server refuses it on page load', async () => {
    localStorage.setItem('clientToken', 'token-a');
    localStorage.setItem('clientTokenExpiry', futureExpiry());
    vi.spyOn(clientPortalAPI, 'validateTokenForInit').mockResolvedValue({ done: false, body: null, message: 'no' } as never);
    const store = configureStore({ reducer: { auth: authReducer } });

    await store.dispatch(initializeAuth());
    expect(store.getState().auth.sessionCheckFailed).toBe(false);
    expect(store.getState().auth.token).toBeNull();
    expect(TokenManager.getToken()).toBeNull();
  });

  it('prevents a stale refreshToken success from mutating clientPortalAPI, TokenManager, or Redux state', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));

    const pendingRefresh = createDeferred<{
      done: boolean;
      body: { token: string; expiresAt: string; clientId: string; organizationId: string };
      message: string | null;
    }>();
    vi.spyOn(clientPortalAPI, 'refreshToken').mockReturnValue(pendingRefresh.promise as never);
    const setTokenSpy = vi.spyOn(clientPortalAPI, 'setToken');
    const managerSetSpy = vi.spyOn(TokenManager, 'setToken');

    const refreshPromise = store.dispatch(refreshToken());
    const expiryB = futureExpiry();
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: expiryB }));
    setTokenSpy.mockClear();
    managerSetSpy.mockClear();

    pendingRefresh.resolve({
      done: true,
      body: { token: 'token-a-refreshed', expiresAt: futureExpiry(), clientId: 'c-a', organizationId: 'org-a' },
      message: null,
    });
    await refreshPromise;

    expect(setTokenSpy).not.toHaveBeenCalled();
    expect(managerSetSpy).not.toHaveBeenCalled();
    expect(store.getState().auth.token).toBe('token-b');
    expect(store.getState().auth.user?.id).toBe('u-b');
    expect(TokenManager.getToken()).toBe('token-b');
  });

  it('prevents a stale refreshToken rejection from clearing a newer session', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));

    const pendingRefresh = createDeferred<never>();
    vi.spyOn(clientPortalAPI, 'refreshToken').mockReturnValue(pendingRefresh.promise);

    const refreshPromise = store.dispatch(refreshToken());
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: futureExpiry() }));

    pendingRefresh.reject({ response: { status: 401 } });
    await refreshPromise;

    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(store.getState().auth.token).toBe('token-b');
    expect(store.getState().auth.error).toBeNull();
    expect(TokenManager.getToken()).toBe('token-b');
  });

  it('keeps normal refreshToken working for the current session', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));

    const nextExpiry = futureExpiry();
    const setTokenSpy = vi.spyOn(clientPortalAPI, 'setToken');
    vi.spyOn(clientPortalAPI, 'refreshToken').mockResolvedValue({
      done: true,
      body: { token: 'token-a-2', expiresAt: nextExpiry, clientId: 'c-a', organizationId: 'org-a' },
      message: null,
    } as never);

    await store.dispatch(refreshToken());

    expect(setTokenSpy).toHaveBeenCalledWith('token-a-2');
    expect(store.getState().auth.token).toBe('token-a-2');
    expect(store.getState().auth.tokenExpiry).toBe(nextExpiry);
    expect(TokenManager.getToken()).toBe('token-a-2');
  });

  it('ignores stale fetchCurrentUser success and failure from an older session', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));

    const pendingSuccess = createDeferred<{ done: boolean; body: ClientUser; message: string | null }>();
    vi.spyOn(clientPortalAPI, 'getCurrentUser').mockReturnValueOnce(pendingSuccess.promise as never);

    const first = store.dispatch(fetchCurrentUser());
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: futureExpiry() }));
    pendingSuccess.resolve({ done: true, body: userA, message: null });
    await first;

    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.user?.id).toBe('u-b');

    const pendingFailure = createDeferred<never>();
    vi.spyOn(clientPortalAPI, 'getCurrentUser').mockReturnValueOnce(pendingFailure.promise);

    const second = store.dispatch(fetchCurrentUser());
    store.dispatch(setAuthSession({ user: userA, token: 'token-a-new', expiresAt: futureExpiry() }));
    pendingFailure.reject(new Error('401'));
    await second;

    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(store.getState().auth.token).toBe('token-a-new');
    expect(store.getState().auth.user?.id).toBe('u-a');
  });

  it('ignores stale switchOrganization success and failure from an older session', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));

    const pendingSwitch = createDeferred<{
      done: boolean;
      body: { token: string; expiresAt: string; clientId: string; organizationId: string };
      message: string | null;
    }>();
    vi.spyOn(clientPortalAPI, 'switchOrganization').mockReturnValueOnce(pendingSwitch.promise as never);
    const setTokenSpy = vi.spyOn(clientPortalAPI, 'setToken');

    const switchPromise = store.dispatch(switchOrganization('org-c'));
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: futureExpiry() }));
    setTokenSpy.mockClear();

    pendingSwitch.resolve({
      done: true,
      body: { token: 'token-c', expiresAt: futureExpiry(), clientId: 'c-c', organizationId: 'org-c' },
      message: null,
    });
    await switchPromise;

    expect(setTokenSpy).not.toHaveBeenCalled();
    expect(store.getState().auth.switchingOrganization).toBe(false);
    expect(store.getState().auth.token).toBe('token-b');
    expect(store.getState().auth.currentOrganizationId).toBe('org-b');
    expect(localStorage.getItem('clientToken')).toBe('token-b');
  });

  it('ignores a stale logoutUser resolution and rejection after a new session starts', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));

    const pendingResolve = createDeferred<void>();
    vi.spyOn(clientPortalAPI, 'logout').mockReturnValueOnce(pendingResolve.promise);

    const firstLogout = store.dispatch(logoutUser());
    store.dispatch(setAuthSession({ user: userB, token: 'token-b', expiresAt: futureExpiry() }));
    pendingResolve.resolve();
    await firstLogout;

    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(store.getState().auth.token).toBe('token-b');
    expect(store.getState().auth.user?.id).toBe('u-b');
    expect(TokenManager.getToken()).toBe('token-b');

    const pendingReject = createDeferred<void>();
    vi.spyOn(clientPortalAPI, 'logout').mockReturnValueOnce(pendingReject.promise);

    const secondLogout = store.dispatch(logoutUser());
    store.dispatch(setAuthSession({ user: userA, token: 'token-a-new', expiresAt: futureExpiry() }));
    pendingReject.reject(new Error('Network down'));
    await secondLogout;

    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(store.getState().auth.token).toBe('token-a-new');
    expect(store.getState().auth.user?.id).toBe('u-a');
    expect(store.getState().auth.error).toBeNull();
    expect(TokenManager.getToken()).toBe('token-a-new');
  });

  it('still clears state and TokenManager on a normal logoutUser failure', async () => {
    const store = configureStore({ reducer: { auth: authReducer } });
    store.dispatch(setAuthSession({ user: userA, token: 'token-a', expiresAt: futureExpiry() }));
    vi.spyOn(clientPortalAPI, 'logout').mockRejectedValueOnce(new Error('Server down'));

    await store.dispatch(logoutUser());

    expect(store.getState().auth.isLoading).toBe(false);
    expect(store.getState().auth.isAuthenticated).toBe(false);
    expect(store.getState().auth.token).toBeNull();
    expect(store.getState().auth.user).toBeNull();
    expect(TokenManager.getToken()).toBeNull();
  });
});
