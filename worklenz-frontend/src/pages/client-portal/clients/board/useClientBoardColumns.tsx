import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { ColumnsType } from 'antd/es/table';
import { Flex, Typography, theme } from '@/shared/antd-imports';
import {
  PortalAvatar,
  formatPortalDate,
  formatPortalDateTime,
  formatRelativeTime,
} from '@/components/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import type { ClientBoardRow } from '@/types/client-portal/v2/board';
import { formatMoney } from '../../invoices/invoices-list-helpers';
import {
  ACTIVITY_COPY,
  NEXT_DATE_COPY,
  PORTAL_STATUS_COPY,
  asLocalDay,
  clientHubPath,
} from './board-helpers';

const SECONDARY_LINE = { display: 'block', fontSize: 12 } as const;
const ELLIPSIS_LINE = { ...SECONDARY_LINE, maxWidth: 240 } as const;

/** The board's columns. The less important ones drop away as the screen narrows. */
export const useClientBoardColumns = (): ColumnsType<ClientBoardRow> => {
  const { t, i18n } = useTranslation('client-portal-v2-board');
  const { token } = theme.useToken();
  const language = i18n.language;

  return useMemo(() => {
    const dash = <Typography.Text type="secondary">{'—'}</Typography.Text>;
    const title = (key: string, defaultValue: string) => t(key, { defaultValue });

    return [
      {
        key: 'client',
        title: title('column.client', 'Client'),
        render: (_, row) => {
          const name = decodeHtmlEntities(row.name);
          const status = PORTAL_STATUS_COPY[row.portal_status];
          return (
            <Flex align="center" gap={12} style={{ minWidth: 0 }}>
              <PortalAvatar name={name} size={32} />
              <div style={{ minWidth: 0, maxWidth: 260 }}>
                <Link
                  to={clientHubPath(row.id)}
                  // The row has its own click handler; without this the page is pushed twice.
                  onClick={event => event.stopPropagation()}
                  style={{ color: token.colorText, fontWeight: 600, overflowWrap: 'anywhere' }}
                >
                  {name}
                </Link>
                <Typography.Text type="secondary" style={SECONDARY_LINE}>
                  {t(status.key, { defaultValue: status.defaultValue })}
                </Typography.Text>
              </div>
            </Flex>
          );
        },
      },
      {
        key: 'last_activity',
        title: title('column.lastActivity', 'Last activity'),
        responsive: ['md'],
        render: (_, row) => {
          const activity = row.last_activity;
          if (!activity) {
            return (
              <Typography.Text type="secondary">
                {t('activity.none', { defaultValue: 'No activity yet' })}
              </Typography.Text>
            );
          }
          const kind = ACTIVITY_COPY[activity.kind];
          const detail = [
            kind ? t(kind.key, { defaultValue: kind.defaultValue }) : null,
            decodeHtmlEntities(activity.title),
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <div>
              <span title={formatPortalDateTime(activity.at, language) ?? undefined}>
                {formatRelativeTime(activity.at, language)}
              </span>
              <Typography.Text
                type="secondary"
                ellipsis={{ tooltip: detail }}
                style={ELLIPSIS_LINE}
              >
                {detail}
              </Typography.Text>
            </div>
          );
        },
      },
      {
        key: 'projects',
        title: title('column.projects', 'Projects'),
        responsive: ['lg'],
        render: (_, row) => row.active_projects,
      },
      {
        key: 'hours',
        title: title('column.hours', 'Hours this month'),
        responsive: ['xl'],
        align: 'right',
        render: (_, row) =>
          t('hoursValue', {
            hours: new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(
              row.hours_this_month
            ),
            defaultValue: '{{hours}} h',
          }),
      },
      {
        key: 'waiting',
        title: title('column.waiting', 'Waiting on you'),
        render: (_, row) =>
          row.waiting_on_you > 0 ? (
            <span
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}
            >
              <span
                aria-hidden
                style={{ width: 8, height: 8, borderRadius: '50%', background: token.colorPrimary }}
              />
              {t('waitingItems', {
                count: row.waiting_on_you,
                defaultValue_one: '{{count}} item',
                defaultValue: '{{count}} items',
              })}
            </span>
          ) : (
            dash
          ),
      },
      {
        key: 'outstanding',
        title: title('column.outstanding', 'Outstanding'),
        responsive: ['sm'],
        align: 'right',
        render: (_, row) => {
          if (row.outstanding.length === 0 && !row.overdue_since) return dash;
          return (
            <div style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
              {row.outstanding.map(money => (
                <div key={money.currency}>{formatMoney(money.amount, money.currency)}</div>
              ))}
              {row.overdue_since && (
                <Typography.Text
                  type="danger"
                  strong
                  style={SECONDARY_LINE}
                  title={t('overdueSince', {
                    date: formatPortalDate(asLocalDay(row.overdue_since), language),
                    defaultValue: 'Overdue since {{date}}',
                  })}
                >
                  {t('overdue', { defaultValue: 'Overdue' })}
                </Typography.Text>
              )}
            </div>
          );
        },
      },
      {
        key: 'coming_up',
        title: title('column.comingUp', 'Coming up'),
        responsive: ['xl'],
        render: (_, row) => {
          const next = row.next_date;
          if (next) {
            const kind = NEXT_DATE_COPY[next.kind];
            const label = [
              kind ? t(kind.key, { defaultValue: kind.defaultValue }) : null,
              decodeHtmlEntities(next.title),
            ]
              .filter(Boolean)
              .join(': ');
            return (
              <div>
                <Typography.Text
                  ellipsis={{ tooltip: label }}
                  style={{ display: 'block', maxWidth: 240 }}
                >
                  {label}
                </Typography.Text>
                <Typography.Text type="secondary" style={SECONDARY_LINE}>
                  {formatPortalDate(asLocalDay(next.date), language)}
                </Typography.Text>
              </div>
            );
          }
          if (row.open_quotes.length > 0) {
            return (
              <div>
                <div>{t('next.quoteOpen', { defaultValue: 'Quote awaiting client' })}</div>
                <Typography.Text type="secondary" style={SECONDARY_LINE}>
                  {row.open_quotes
                    .map(money => formatMoney(money.amount, money.currency))
                    .join(' · ')}
                </Typography.Text>
              </div>
            );
          }
          return (
            <Typography.Text type="secondary">
              {t('next.none', { defaultValue: 'No dates set' })}
            </Typography.Text>
          );
        },
      },
    ];
  }, [t, language, token]);
};
