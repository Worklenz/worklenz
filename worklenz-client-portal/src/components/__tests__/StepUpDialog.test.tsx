import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import { clientPortalApi } from '@/store/api';
import authReducer from '@/store/slices/authSlice';
import { signalStepUpRequired } from '@/utils/stepUp';
import { peekPrefillEmail, peekReturnOrganization, peekReturnTo } from '@/utils/returnTo';
import { savePaymentDraft } from '@/utils/paymentDraft';

const logoutMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('@/services/api', () => ({
  default: { logout: logoutMock, clearToken: vi.fn() },
  clientPortalAPI: { logout: logoutMock, clearToken: vi.fn() },
}));

import StepUpDialog from '../StepUpDialog';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', fallbackLng: false, resources: {}, interpolation: { escapeValue: false }, returnEmptyString: false });

const mount = () => {
  const initialAuth = authReducer(undefined, { type: '@@init' });
  const store = configureStore({
    preloadedState: {
      auth: {
        ...initialAuth,
        isAuthenticated: true,
        isLoading: false,
        token: 'link-token',
        user: {
          id: 'u-alex',
          email: 'alex@brandbase.com',
          name: 'Alex Chen',
          organizationId: 'org-1',
          permissions: [],
          role: 'admin' as const,
        },
      },
    },
    reducer: { [clientPortalApi.reducerPath]: clientPortalApi.reducer, auth: authReducer },
    middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
  });

  render(
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <ConfigProvider theme={{ token: { motion: false } }}>
          <MemoryRouter initialEntries={['/account']}>
            <StepUpDialog />
            <Routes>
              <Route path="/account" element={<div>account</div>} />
              <Route path="/auth/login" element={<div>sign-in</div>} />
            </Routes>
          </MemoryRouter>
        </ConfigProvider>
      </I18nextProvider>
    </Provider>
  );

  return { store };
};

describe('StepUpDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, '', '/account');
  });

  it('opens only one dialog for concurrent step-up events and Cancel keeps the session', async () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'ref 123', hadFile: false });
    const { store } = mount();
    act(() => {
      signalStepUpRequired();
      signalStepUpRequired();
    });

    const dialogs = await screen.findAllByRole('dialog');
    expect(dialogs).toHaveLength(1);
    expect(screen.getByText(/one-time email code because you signed in from a shared link/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(logoutMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).toBeNull();
  });

  it('Continue signs out, remembers return path, organization and email, and navigates to sign-in', async () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'ref 123', hadFile: true });
    const { store } = mount();
    act(() => {
      signalStepUpRequired();
    });

    await screen.findByRole('dialog');
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(logoutMock).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('sign-in')).toBeInTheDocument();
    expect(store.getState().auth.isAuthenticated).toBe(false);
    expect(peekReturnTo()).toBe('/account');
    expect(peekReturnOrganization()).toBe('org-1');
    expect(peekPrefillEmail()).toBe('alex@brandbase.com');
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).not.toBeNull();
  });
});
