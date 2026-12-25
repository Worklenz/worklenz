import { useTranslation } from 'react-i18next';
import { Alert, Button, Col, Row } from '@/shared/antd-imports';
import { StatCard, formatPortalDate } from '@/components/client-portal/v2';
import type { MoneyByCurrency } from '@/types/client-portal/v2';
import { HUB_NS, formatCurrencyAmount } from './hub-helpers';
import type { BoardRowQuery } from './types';

/** One line per currency: amounts in different currencies are never added together. */
const Money = ({ amounts, locale }: { amounts: MoneyByCurrency[]; locale: string }) =>
  amounts.length === 0 ? (
    <>{'—'}</>
  ) : (
    <>
      {amounts.map(entry => (
        <div key={entry.currency}>{formatCurrencyAmount(entry.currency, entry.amount, locale)}</div>
      ))}
    </>
  );

export const KeyFigures = ({ boardQuery }: { boardQuery: BoardRowQuery }) => {
  const { t, i18n } = useTranslation(HUB_NS);
  const row = boardQuery.currentData?.body;

  if (boardQuery.isError && !row) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('figures.error', { defaultValue: 'The key figures could not be loaded.' })}
        action={
          <Button size="small" onClick={() => boardQuery.refetch()}>
            {t('retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }

  const pending = '…';
  const overdueSince = formatPortalDate(row?.overdue_since, i18n.language);
  const figures = [
    {
      key: 'projects',
      label: t('figures.activeProjects', { defaultValue: 'Active projects' }),
      value: row ? row.active_projects : pending,
    },
    {
      key: 'hours',
      label: t('figures.hoursThisMonth', { defaultValue: 'Hours this month' }),
      value: row
        ? t('figures.hours', {
            value: new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 }).format(
              row.hours_this_month
            ),
            defaultValue: '{{value}} h',
          })
        : pending,
    },
    {
      key: 'quotes',
      label: t('figures.openQuotes', { defaultValue: 'Open quotes' }),
      value: row ? <Money amounts={row.open_quotes} locale={i18n.language} /> : pending,
    },
    {
      key: 'outstanding',
      label: t('figures.outstanding', { defaultValue: 'Outstanding' }),
      value: row ? <Money amounts={row.outstanding} locale={i18n.language} /> : pending,
      sub: overdueSince
        ? t('figures.overdueSince', { date: overdueSince, defaultValue: 'Overdue since {{date}}' })
        : undefined,
      tone: overdueSince ? ('danger' as const) : undefined,
    },
  ];

  return (
    <Row gutter={[12, 12]} aria-busy={!row}>
      {figures.map(figure => (
        <Col key={figure.key} xs={12} lg={6}>
          <StatCard label={figure.label} value={figure.value} sub={figure.sub} tone={figure.tone} />
        </Col>
      ))}
    </Row>
  );
};
