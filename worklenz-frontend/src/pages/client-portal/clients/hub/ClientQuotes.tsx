import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { ColumnsType } from 'antd/es/table';
import { Tag, Typography } from '@/shared/antd-imports';
import {
  useGetQuotesQuery,
  type ClientPortalQuote,
} from '@/api/client-portal/client-portal-quotes-api';
import { PortalPagedTable, formatPortalDate, usePortalPaging } from '@/components/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { QUOTE_STATUS_TAG_COLOR, normalizeQuoteStatus } from '../../quotes/quotes-list-helpers';
import { HUB_NS, formatCurrencyAmount, quotePath } from './hub-helpers';

const STATUS_LABELS = {
  draft: 'Draft',
  sent: 'Sent',
  accepted: 'Accepted',
  declined: 'Declined',
  expired: 'Expired',
} as const;

interface ClientQuotesProps {
  organizationId: string;
  organizationName: string;
}

/** Quotes sent or drafted for this client. A row opens the quote, where its status and actions live. */
export const ClientQuotes = ({ organizationId, organizationName }: ClientQuotesProps) => {
  const { t, i18n } = useTranslation(HUB_NS);
  const navigate = useNavigate();
  const paging = usePortalPaging();
  const query = useGetQuotesQuery(
    { clientId: organizationId, page: paging.page, limit: paging.limit },
    { refetchOnMountOrArgChange: true }
  );
  const list = query.currentData?.body;

  const columns: ColumnsType<ClientPortalQuote> = [
    {
      key: 'number',
      title: t('quotes.columns.number', { defaultValue: 'Quote' }),
      render: (_value, quote) => (
        <Typography.Link
          href={quotePath(quote.id)}
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            navigate(quotePath(quote.id));
          }}
        >
          {quote.quoteNumber}
        </Typography.Link>
      ),
    },
    {
      key: 'project',
      title: t('quotes.columns.project', { defaultValue: 'Project' }),
      render: (_value, quote) =>
        decodeHtmlEntities(quote.projectName || quote.serviceName || '') || '—',
    },
    {
      key: 'amount',
      title: t('quotes.columns.amount', { defaultValue: 'Amount' }),
      render: (_value, quote) => formatCurrencyAmount(quote.currency, quote.amount, i18n.language),
    },
    {
      key: 'status',
      title: t('quotes.columns.status', { defaultValue: 'Status' }),
      render: (_value, quote) => {
        const status = normalizeQuoteStatus(quote.status);
        return (
          <Tag color={QUOTE_STATUS_TAG_COLOR[status]}>
            {t(`quotes.status.${status}`, { defaultValue: STATUS_LABELS[status] })}
          </Tag>
        );
      },
    },
    {
      key: 'validUntil',
      title: t('quotes.columns.validUntil', { defaultValue: 'Valid until' }),
      render: (_value, quote) => formatPortalDate(quote.validUntil, i18n.language) ?? '—',
    },
  ];

  return (
    <PortalPagedTable<ClientPortalQuote>
      ariaLabel={t('quotes.tableLabel', { defaultValue: 'Quotes for this client' })}
      columns={columns}
      rows={list?.quotes ?? []}
      rowKey={quote => quote.id}
      total={list?.total ?? 0}
      paging={paging}
      loading={query.isLoading || (query.isFetching && !list)}
      isError={query.isError}
      onRetry={() => query.refetch()}
      onRowClick={quote => navigate(quotePath(quote.id))}
      emptyText={t('quotes.empty', {
        name: organizationName,
        defaultValue: 'No quotes for {{name}} yet.',
      })}
    />
  );
};
