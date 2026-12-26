import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ConfigProvider } from 'antd';
import { I18nextProvider } from 'react-i18next';
import i18next from 'i18next';

const getInvoicesMock = vi.hoisted(() => vi.fn());
vi.mock('@/services/api', () => ({
  default: { getInvoices: getInvoicesMock },
  clientPortalAPI: { getInvoices: getInvoicesMock },
}));

import InvoicesPage from '../InvoicesPage';

const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  fallbackLng: false,
  resources: {
    en: {
      translation: {
        invoices: {
          title: 'Invoices',
          description: 'View invoices',
          noInvoicesYet: 'No invoices yet',
          invoiceNo: 'Invoice #',
          service: 'Service',
          amount: 'Amount',
          status: 'Status',
          dueDate: 'Due Date',
          paid: 'Paid',
          pending: 'Pending',
          overdue: 'Overdue',
          cancelled: 'Cancelled',
        },
      },
    },
  },
  interpolation: { escapeValue: false },
});

const renderInvoices = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter>
          <InvoicesPage />
        </MemoryRouter>
      </ConfigProvider>
    </I18nextProvider>
  );

describe('InvoicesPage pagination recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('goes back to the last valid page when the selected page is empty but total > 0', async () => {
    const page1 = Array.from({ length: 10 }, (_, idx) => ({
      id: `inv-${idx + 1}`,
      invoiceNumber: `INV-${idx + 1}`,
      amount: 100 + idx,
      currency: 'USD',
      status: 'pending',
      dueDate: '2026-06-30',
    }));

    getInvoicesMock
      .mockResolvedValueOnce({ done: true, body: { invoices: page1, total: 11 } })
      .mockResolvedValueOnce({ done: true, body: { invoices: [], total: 10 } })
      .mockResolvedValueOnce({ done: true, body: { invoices: page1, total: 10 } });

    renderInvoices();
    expect(await screen.findByText('INV-1')).toBeInTheDocument();

    const page2Item = document.querySelector('.ant-pagination-item-2') as HTMLElement;
    expect(page2Item).not.toBeNull();
    await userEvent.click(page2Item);

    await waitFor(() => expect(getInvoicesMock).toHaveBeenCalledTimes(3));
    expect(getInvoicesMock).toHaveBeenNthCalledWith(2, { page: 2, limit: 10 });
    expect(getInvoicesMock).toHaveBeenNthCalledWith(3, { page: 1, limit: 10 });
    expect(await screen.findByText('INV-1')).toBeInTheDocument();
    expect(screen.queryByText('No invoices yet')).not.toBeInTheDocument();
  });

  it('keeps the empty state when total is 0', async () => {
    getInvoicesMock.mockResolvedValueOnce({ done: true, body: { invoices: [], total: 0 } });
    renderInvoices();
    expect(await screen.findByText('No invoices yet')).toBeInTheDocument();
  });
});
