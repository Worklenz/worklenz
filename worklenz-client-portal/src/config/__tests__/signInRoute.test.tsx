import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  requestSignInCode: vi.fn(),
  verifySignInCode: vi.fn(),
  switchOrganization: vi.fn(),
  setToken: vi.fn(),
  getToken: vi.fn(() => null),
  clearToken: vi.fn(),
}));
const visited = vi.hoisted(() => [] as string[]);

vi.mock('@/services/api', () => ({ default: api, clientPortalAPI: api }));
// Stands in for every signed-in page and records which ones were opened.
vi.mock('@/components/layout/ClientLayout', () => ({
  default: function LayoutProbe() {
    const { pathname } = useLocation();
    visited.push(pathname);
    return <div data-testid="signed-in-page">{pathname}</div>;
  },
}));

import { AppRoutes } from '@/config/routes.config';
import { clientPortalApi } from '@/store/api';
import authReducer from '@/store/slices/authSlice';
import uiReducer from '@/store/slices/uiSlice';
import { saveReturnOrganization, saveReturnTo } from '@/utils/returnTo';

const expiresAt = '2030-01-01T00:00:00.000Z';
const user = {
  id: 'login-1',
  email: 'alex@brandbase.com',
  name: 'Alex',
  role: 'admin',
  organizationId: 'team-1',
  organizations: [
    { id: 'cuo-1', name: 'Team 1', teamId: 'team-1', clientId: 'c1', isDefault: true },
    { id: 'cuo-2', name: 'Team 2', teamId: 'team-2', clientId: 'c2', isDefault: false },
  ],
};

const renderApp = () => {
  const store = configureStore({
    reducer: { auth: authReducer, ui: uiReducer, [clientPortalApi.reducerPath]: clientPortalApi.reducer },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });
  render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/auth/login']}>
        <AppRoutes />
      </MemoryRouter>
    </Provider>
  );
  return store;
};

beforeEach(() => {
  vi.clearAllMocks();
  visited.length = 0;
  localStorage.clear();
  sessionStorage.clear();
  api.requestSignInCode.mockResolvedValue({ done: true, body: { sent: true } });
  api.verifySignInCode.mockResolvedValue({ done: true, body: { token: 'team-1-token', expiresAt, user } });
});

describe('the sign-in route', () => {
  it('opens no page until the saved team is active, then opens the saved page', async () => {
    let finishSwitch!: (value: unknown) => void;
    api.switchOrganization.mockReturnValue(new Promise(resolve => { finishSwitch = resolve; }));
    saveReturnTo('/approvals/ap-team2');
    saveReturnOrganization('team-2');
    const store = renderApp();

    await userEvent.type(await screen.findByLabelText('Email address'), user.email);
    await userEvent.click(screen.getByRole('button', { name: 'Send me a code' }));
    await screen.findByText(/We sent a 6-digit code/);
    await userEvent.click(screen.getAllByRole('textbox')[0]);
    await userEvent.keyboard('482913');

    await vi.waitFor(() => expect(api.switchOrganization).toHaveBeenCalledWith('team-2'));
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(visited).toEqual([]);

    await act(async () => {
      finishSwitch({ done: true, body: { token: 'team-2-token', expiresAt, organizationId: 'team-2', clientId: 'c2' } });
    });
    expect(await screen.findByTestId('signed-in-page')).toHaveTextContent('/approvals/ap-team2');
    expect(new Set(visited)).toEqual(new Set(['/approvals/ap-team2']));
    expect(store.getState().auth.currentOrganizationId).toBe('team-2');
  });
});
