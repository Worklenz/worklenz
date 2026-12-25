import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderPortal } from '@/test/renderPortal';
import { InvoicesGate } from '@/components/v2/InvoicesGate';
import InvoiceDetailsPage from '@/pages/InvoiceDetailsPage';
import { ApprovalDetail } from '@/pages/v2/approvals/ApprovalDetail';
import clientPortalAPI from '@/services/api';

describe('billing and approval capabilities', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('blocks invoices route when viewBilling is false even if invoicesVisible is true', async () => {
    renderPortal(
      <InvoicesGate>
        <div>Invoices content</div>
      </InvoicesGate>,
      {
        path: '/invoices',
        route: '/invoices',
        scenario: { userId: 'u-jamie', invoicesVisible: true, seesBilling: false },
      }
    );

    expect(await screen.findByText("This item isn't available")).toBeInTheDocument();
    expect(screen.queryByText('Invoices content')).not.toBeInTheDocument();
  });

  it('shows Submit Payment Proof only when both approve and viewBilling are true', async () => {
    vi.spyOn(clientPortalAPI, 'getInvoiceDetails').mockResolvedValue({
      done: true,
      body: {
        id: 'inv-043',
        invoiceNumber: 'INV-043',
        amount: 4200,
        currency: 'USD',
        status: 'sent',
        dueDate: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        isOverdue: false,
        client: { name: 'Jamie Wu', companyName: 'Brandbase', email: 'jamie@brandbase.com' },
      },
    });

    // Billing visible, approve false -> Download shown, Submit Payment Proof hidden.
    const view1 = renderPortal(<InvoiceDetailsPage />, {
      path: '/invoices/:id',
      route: '/invoices/inv-043',
      scenario: { userId: 'u-jamie', invoicesVisible: true, seesBilling: true, canApprove: false },
    });
    expect(await screen.findByRole('button', { name: /Download Invoice/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit Payment Proof/ })).not.toBeInTheDocument();
    view1.unmount();

    // Both approve and viewBilling true -> Submit Payment Proof shown.
    renderPortal(<InvoiceDetailsPage />, {
      path: '/invoices/:id',
      route: '/invoices/inv-043',
      scenario: { userId: 'u-jamie', invoicesVisible: true, seesBilling: true, canApprove: true },
    });
    expect(await screen.findByRole('button', { name: /Submit Payment Proof/ })).toBeInTheDocument();
  });

  it('shows UnavailableState when invoice details returns 403 BILLING_FORBIDDEN', async () => {
    vi.spyOn(clientPortalAPI, 'getInvoiceDetails').mockRejectedValue({
      response: { status: 403, data: { body: { code: 'BILLING_FORBIDDEN' } } },
    });

    renderPortal(<InvoiceDetailsPage />, {
      path: '/invoices/:id',
      route: '/invoices/inv-043',
      scenario: { invoicesVisible: true, seesBilling: true },
    });

    expect(await screen.findByText("This item isn't available")).toBeInTheDocument();
  });

  it('uses neutral permission wording in ApprovalDetail without claiming only Client Admins can approve', async () => {
    renderPortal(<ApprovalDetail id="ap123" onClose={() => undefined} />, {
      scenario: { userId: 'u-jamie', canApprove: false },
    });

    await waitFor(() => {
      expect(screen.getByText(/you can view this approval but not decide it/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/Only a Client Admin can approve/i)).not.toBeInTheDocument();
  });
});
