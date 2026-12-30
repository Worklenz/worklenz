import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Typography } from '@/shared/antd-imports';
import type { OrganizationPortalAccess } from '@/types/client-portal/v2';
import { InvoicesTable } from '../../invoices/Invoices-table/invoices-table';
import type { HubTab } from '../workspace/workspace-helpers';
import { ClientQuotes } from './ClientQuotes';
import { HUB_NS, newInvoicePath, newQuotePath } from './hub-helpers';

interface QuotesInvoicesTabProps {
  organizationId: string;
  organizationName: string;
  portalAccess: OrganizationPortalAccess;
  onOpenTab: (tab: HubTab) => void;
}

/** This client's quotes and invoices, with a warning up front when nobody there can sign in to see them. */
export const QuotesInvoicesTab = ({
  organizationId,
  organizationName,
  portalAccess,
  onOpenTab,
}: QuotesInvoicesTabProps) => {
  const { t } = useTranslation(HUB_NS);
  const navigate = useNavigate();

  const heading = (title: string, action: string, path: string) => (
    <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
      <Typography.Title level={5} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => navigate(path)}>
        {action}
      </Button>
    </Flex>
  );

  return (
    <Flex vertical gap={16}>
      {/* Shown before any billing action, not after one fails. */}
      {portalAccess !== 'active' && (
        <Alert
          type="warning"
          showIcon
          message={t('money.warningTitle', {
            name: organizationName,
            defaultValue: '{{name}} can’t use their portal yet',
          })}
          description={t('money.warningDescription', {
            defaultValue:
              'Nobody there has accepted an invitation, so they can’t view quotes or pay invoices in their portal. You can still create them. Invite someone first if they should see them.',
          })}
          action={
            <Button size="small" onClick={() => onOpenTab('people')}>
              {t('money.managePeople', { defaultValue: 'Manage people' })}
            </Button>
          }
        />
      )}

      {heading(
        t('money.quotes', { defaultValue: 'Quotes' }),
        t('money.newQuote', { defaultValue: 'New quote' }),
        newQuotePath(organizationId)
      )}
      <ClientQuotes organizationId={organizationId} organizationName={organizationName} />

      {heading(
        t('money.invoices', { defaultValue: 'Invoices' }),
        t('money.newInvoice', { defaultValue: 'New invoice' }),
        newInvoicePath(organizationId)
      )}
      <InvoicesTable clientId={organizationId} embedded />
    </Flex>
  );
};
