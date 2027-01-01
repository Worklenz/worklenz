import type { ReactNode } from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InvoiceAccountingContext, type InvoiceAccountingStatus } from '@/addons/invoice-accounting-context';

const mocks = vi.hoisted(() => ({
  status: undefined as InvoiceAccountingStatus | undefined,
  refetch: vi.fn(),
  sendInvoice: vi.fn(() => ({ unwrap: () => Promise.resolve({}) })),
  deleteInvoice: vi.fn(() => ({ unwrap: () => Promise.resolve({}) })),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options: Record<string, unknown> = {}) => {
      let value = String(options.defaultValue ?? key);
      Object.entries(options).forEach(([param, paramValue]) => {
        value = value.replace(`{{${param}}}`, String(paramValue));
      });
      return value;
    },
  }),
}));

vi.mock('../../../utils/dateUtils', () => ({ formatDate: () => 'Sep 20, 2026' }));

vi.mock('./invoice-details/invoice-preview-modal', () => ({
  default: () => null,
}));

vi.mock('@/addons/invoice-accounting-context', async importOriginal => {
  const actual = await importOriginal<typeof import('@/addons/invoice-accounting-context')>();
  return {
    ...actual,
    InvoiceAccountingProvider: ({ children }: { children: ReactNode }) => (
      <InvoiceAccountingContext.Provider
        value={{
          statuses: mocks.status ? { [mocks.status.invoiceId]: mocks.status } : {},
          isLoading: false,
          isEnabled: Boolean(mocks.status),
          retryingMappingId: null,
          retry: async () => undefined,
          refresh: () => undefined,
        }}
      >
        {children}
      </InvoiceAccountingContext.Provider>
    ),
    InvoiceAccountingStatusSlot: ({ mode }: { mode: string }) =>
      mocks.status ? <div data-testid={`acct-slot-${mode}`}>Synced</div> : null,
  };
});

vi.mock('../../../api/client-portal/client-portal-api', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../api/client-portal/client-portal-api')>()),
  useGetInvoiceDetailsQuery: () => ({
    data: {
      done: true,
      body: {
        id: 'inv-1',
        invoiceNumber: 'INV-001',
        amount: 250,
        currency: 'USD',
        status: 'sent',
        paymentStatus: 'unpaid',
        paidAmount: 0,
        createdAt: '2026-09-01',
        dueDate: '2099-09-30',
        client: { name: 'Beacon Logistics' },
        request: null,
        createdBy: { name: 'Owner' },
      },
    },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: mocks.refetch,
  }),
  useSendInvoiceMutation: () => [mocks.sendInvoice, { isLoading: false }],
  useDeleteInvoiceMutation: () => [mocks.deleteInvoice],
  useRecordInvoicePaymentMutation: () => [vi.fn(), { isLoading: false }],
}));

import InvoiceDetailModal from './InvoiceDetailModal';

function renderDetail() {
  return render(
    <MemoryRouter initialEntries={['/worklenz/client-portal/invoices/inv-1']}>
      <Routes>
        <Route path="/worklenz/client-portal/invoices/:invoiceId" element={<InvoiceDetailModal />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('InvoiceDetailModal accounting integration', () => {
  beforeEach(() => {
    mocks.status = undefined;
  });

  it('keeps Record Payment enabled and shows no accounting UI when absent/unmapped', () => {
    renderDetail();

    expect(screen.getByRole('button', { name: 'Record Payment' })).not.toBeDisabled();
    expect(screen.queryByTestId('acct-slot-detail')).not.toBeInTheDocument();
    expect(screen.queryByTestId('acct-slot-tag')).not.toBeInTheDocument();
  });

  it('disables Record Payment and renders accounting status slots when synced', () => {
    mocks.status = {
      invoiceId: 'inv-1',
      mappingId: 'map-1',
      connectionId: 'conn-1',
      connectorId: 'xero',
      connectorName: 'Xero',
      syncStatus: 'synced',
      reason: null,
      externalId: 'xero-1',
      externalUrl: 'https://go.xero.com/AccountsReceivable/View.aspx?InvoiceID=1',
      hasExternalCopy: true,
      updatedAt: '2026-12-31T10:00:00.000Z',
    };

    renderDetail();

    expect(screen.getByRole('button', { name: 'Record Payment' })).toBeDisabled();
    expect(screen.getByTestId('acct-slot-detail')).toBeInTheDocument();
    expect(screen.getByTestId('acct-slot-tag')).toBeInTheDocument();
  });
});
