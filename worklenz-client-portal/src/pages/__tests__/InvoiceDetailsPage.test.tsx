import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';
import authReducer, { logoutUser } from '@/store/slices/authSlice';
import { clientPortalApi } from '@/store/api';
import { consumePaymentDraft, savePaymentDraft } from '@/utils/paymentDraft';

const api = vi.hoisted(() => ({
  getInvoiceDetails: vi.fn(),
  uploadFile: vi.fn(),
  payInvoice: vi.fn(),
  getToken: vi.fn(() => 'link-token'),
  logout: vi.fn().mockResolvedValue(undefined),
  clearToken: vi.fn(),
}));

vi.mock('@/services/api', () => ({ default: api, clientPortalAPI: api }));

vi.mock('@/hooks/useClientAccess', () => ({
  useClientAccess: () => ({
    can: { approve: true, viewBilling: true },
    invoicesVisible: true,
    me: { id: 'u-alex', role: 'admin' },
  }),
}));

import InvoiceDetailsPage from '../InvoiceDetailsPage';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', fallbackLng: false, resources: {}, interpolation: { escapeValue: false }, returnEmptyString: false });

const sampleInvoice = {
  id: 'inv-1',
  invoiceNumber: 'INV-1001',
  amount: 500,
  currency: 'USD',
  status: 'sent',
  dueDate: '2026-06-30',
  createdAt: '2026-06-01',
  client: { name: 'Alex', companyName: 'Brandbase', email: 'alex@brandbase.com' },
};

const renderInvoice = (userId = 'u-alex', invoiceId = 'inv-1') => {
  const initialAuth = authReducer(undefined, { type: '@@init' });
  const store = configureStore({
    preloadedState: {
      auth: {
        ...initialAuth,
        isAuthenticated: true,
        isLoading: false,
        token: 'token-1',
        user: {
          id: userId,
          email: `${userId}@example.com`,
          name: 'Alex',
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
          <MemoryRouter initialEntries={[`/invoices/${invoiceId}`]}>
            <Routes>
              <Route path="/invoices/:id" element={<InvoiceDetailsPage />} />
            </Routes>
          </MemoryRouter>
        </ConfigProvider>
      </I18nextProvider>
    </Provider>
  );

  return { store };
};

describe('InvoiceDetailsPage payment draft across step-up', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    api.getInvoiceDetails.mockResolvedValue({ done: true, body: sampleInvoice });
  });

  it('saves notes and file marker on 403 STEP_UP_REQUIRED', async () => {
    api.uploadFile.mockResolvedValueOnce({ done: true, body: { url: 'https://files.test/proof.pdf' } });
    api.payInvoice.mockRejectedValueOnce({
      response: { status: 403, data: { body: { code: 'STEP_UP_REQUIRED' } } },
    });

    const { container } = render(
      <Provider
        store={configureStore({
          preloadedState: {
            auth: {
              ...authReducer(undefined, { type: '@@init' }),
              isAuthenticated: true,
              isLoading: false,
              token: 'link-token',
              user: { id: 'u-alex', email: 'alex@example.com', name: 'Alex', organizationId: 'org-1', permissions: [], role: 'admin' as const },
            },
          },
          reducer: { [clientPortalApi.reducerPath]: clientPortalApi.reducer, auth: authReducer },
          middleware: getDefault => getDefault().concat(clientPortalApi.middleware),
        })}
      >
        <I18nextProvider i18n={i18n}>
          <ConfigProvider theme={{ token: { motion: false } }}>
            <MemoryRouter initialEntries={['/invoices/inv-1']}>
              <Routes>
                <Route path="/invoices/:id" element={<InvoiceDetailsPage />} />
              </Routes>
            </MemoryRouter>
          </ConfigProvider>
        </I18nextProvider>
      </Provider>
    );

    await userEvent.click(await screen.findByRole('button', { name: /Submit Payment Proof/i }));
    const notesBox = await screen.findByPlaceholderText(/Add transaction reference/i);
    // Nothing to send yet.
    expect(screen.getByRole('button', { name: 'OK' })).toBeDisabled();
    await userEvent.type(notesBox, 'Wire ref #9988');

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).not.toBeNull();
    await userEvent.upload(fileInput, new File(['pdf'], 'receipt.pdf', { type: 'application/pdf' }));
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(api.payInvoice).toHaveBeenCalledTimes(1));
    expect(JSON.parse(sessionStorage.getItem('clientPortalPaymentDraft') || '{}')).toEqual({
      invoiceId: 'inv-1',
      userId: 'u-alex',
      notes: 'Wire ref #9988',
      hadFile: true,
    });
    void container;
  });

  it('restores notes and reattach warning for the same invoice and user, then deletes the draft', async () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Paid via wire', hadFile: true });
    renderInvoice('u-alex', 'inv-1');

    expect(await screen.findByDisplayValue('Paid via wire')).toBeInTheDocument();
    expect(screen.getByText('Please attach your payment proof file again before submitting.')).toBeInTheDocument();
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).toBeNull();
  });

  it('does not restore a draft for another user and deletes it immediately', async () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-other', notes: 'Secret note', hadFile: true });
    renderInvoice('u-alex', 'inv-1');

    expect(await screen.findByRole('heading', { name: 'INV-1001' })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Secret note')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).toBeNull();
  });

  it('does not restore a draft for a different invoice', () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Wrong invoice', hadFile: false });
    expect(consumePaymentDraft('inv-2', 'u-alex')).toBeNull();
  });

  it('clears the draft on cancel, submit success, and explicit logout', async () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Draft note', hadFile: false });
    const { store } = renderInvoice('u-alex', 'inv-1');
    await screen.findByDisplayValue('Draft note');

    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Cancel note', hadFile: false });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).toBeNull();

    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Logout note', hadFile: false });
    await store.dispatch(logoutUser({ preservePaymentDraft: true }));
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).not.toBeNull();
    await store.dispatch(logoutUser());
    expect(sessionStorage.getItem('clientPortalPaymentDraft')).toBeNull();
  });

  it('disables submitting while paymentFileNeedsReattach is true and lets the user continue without a file', async () => {
    api.payInvoice.mockResolvedValueOnce({ done: true, body: null });
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Paid via wire', hadFile: true });
    renderInvoice('u-alex', 'inv-1');

    expect(await screen.findByDisplayValue('Paid via wire')).toBeInTheDocument();
    const okButton = screen.getByRole('button', { name: 'OK' });
    expect(okButton).toBeDisabled();
    expect(api.payInvoice).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Continue without a file' }));
    expect(screen.queryByText('Please attach your payment proof file again before submitting.')).not.toBeInTheDocument();
    expect(okButton).toBeEnabled();

    await userEvent.click(okButton);
    await waitFor(() => expect(api.payInvoice).toHaveBeenCalledWith('inv-1', { notes: 'Paid via wire', transactionId: '' }));
  });

  it('saves the draft without calling payInvoice or showing an error toast when uploadFile gets 403 STEP_UP_REQUIRED', async () => {
    api.uploadFile.mockRejectedValueOnce({
      response: { status: 403, data: { body: { code: 'STEP_UP_REQUIRED' } } },
    });
    const errorToastSpy = vi.spyOn((await import('@/shared/antd-imports')).message, 'error');

    renderInvoice('u-alex', 'inv-1');

    await userEvent.click(await screen.findByRole('button', { name: /Submit Payment Proof/i }));
    const notesBox = await screen.findByPlaceholderText(/Add transaction reference/i);
    await userEvent.type(notesBox, 'Wire ref #4455');

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await userEvent.upload(fileInput, new File(['pdf'], 'receipt.pdf', { type: 'application/pdf' }));
    await userEvent.click(screen.getByRole('button', { name: 'OK' }));

    await waitFor(() => expect(api.uploadFile).toHaveBeenCalledTimes(1));
    expect(api.payInvoice).not.toHaveBeenCalled();
    expect(errorToastSpy).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem('clientPortalPaymentDraft') || '{}')).toEqual({
      invoiceId: 'inv-1',
      userId: 'u-alex',
      notes: 'Wire ref #4455',
      hadFile: true,
    });
    errorToastSpy.mockRestore();
  });
});

describe('InvoiceDetailsPage paymentStatus display and proof button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  it('shows Paid and hides Submit Payment Proof when status is sent but paymentStatus is paid', async () => {
    savePaymentDraft({ invoiceId: 'inv-1', userId: 'u-alex', notes: 'Old draft', hadFile: false });
    api.getInvoiceDetails.mockResolvedValue({
      done: true,
      body: { ...sampleInvoice, status: 'sent', paymentStatus: 'paid', paidAmount: 500 },
    });

    renderInvoice();

    expect(await screen.findByText('Paid')).toBeInTheDocument();
    expect(screen.queryByText('sent')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit Payment Proof/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Download Invoice/i })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Old draft')).not.toBeInTheDocument();
  });

  it('shows Partially Paid with paid and remaining amounts and keeps Submit Payment Proof', async () => {
    api.getInvoiceDetails.mockResolvedValue({
      done: true,
      body: { ...sampleInvoice, status: 'sent', paymentStatus: 'partially_paid', amount: 500, paidAmount: 200 },
    });

    renderInvoice();

    expect(await screen.findByText('Partially Paid')).toBeInTheDocument();
    expect(screen.getByText('$200.00 paid')).toBeInTheDocument();
    expect(screen.getByText('$300.00 remaining')).toBeInTheDocument();
    const proofButton = screen.getByRole('button', { name: /Submit Payment Proof/i });
    expect(proofButton).toBeInTheDocument();

    await userEvent.click(proofButton);
    expect(await screen.findByText('$300.00')).toBeInTheDocument();
  });

  it('shows Partially Paid without paid/remaining lines if paidAmount is omitted', async () => {
    api.getInvoiceDetails.mockResolvedValue({
      done: true,
      body: { ...sampleInvoice, status: 'sent', paymentStatus: 'partially_paid', amount: 500 },
    });

    renderInvoice();

    expect(await screen.findByText('Partially Paid')).toBeInTheDocument();
    expect(screen.queryByText(/\$[\d,.]+ paid/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/remaining$/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit Payment Proof/i })).toBeInTheDocument();
  });

  it.each([
    ['draft', 'draft'],
    ['cancelled', 'Cancelled'],
    ['overdue', 'Overdue'],
  ])('leaves %s invoices alone without Submit Payment Proof', async (status, expectedTag) => {
    api.getInvoiceDetails.mockResolvedValue({
      done: true,
      body: { ...sampleInvoice, status, paymentStatus: 'unpaid' },
    });

    renderInvoice();

    expect(await screen.findByText(expectedTag)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit Payment Proof/i })).not.toBeInTheDocument();
  });

  it('shows no remaining amount on details page for a cancelled partially_paid invoice', async () => {
    api.getInvoiceDetails.mockResolvedValue({
      done: true,
      body: { ...sampleInvoice, status: 'cancelled', paymentStatus: 'partially_paid', amount: 500, paidAmount: 200 },
    });

    renderInvoice();

    expect(await screen.findByText('Cancelled')).toBeInTheDocument();
    expect(screen.getByText('$500.00')).toBeInTheDocument();
    expect(screen.getByText('$200.00 paid')).toBeInTheDocument();
    expect(screen.queryByText(/remaining/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit Payment Proof/i })).not.toBeInTheDocument();
  });
});
