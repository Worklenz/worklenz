import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { RightOutlined } from '@ant-design/icons';
import { Card, Flex, Typography, theme } from '@/shared/antd-imports';
import { useGetPortalInboxQuery } from '@/api/client-portal/portal-board-api';
import { formatRelativeTime } from '@/components/client-portal/v2';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import type { InboxItem, InboxItemType, InboxReason, InboxSide } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { HUB_NS, inboxItemPath, inboxPath } from './hub-helpers';
import { SectionState } from './SectionState';

/** More than this is what the inbox is for. */
const ITEMS_PER_SIDE = 5;

const TYPE_LABELS: Record<InboxItemType, string> = {
  approval: 'Approval',
  change_request: 'Change request',
  message: 'Message',
  quote: 'Quote',
};

const REASON_LABELS: Record<InboxReason, string> = {
  needs_estimate: 'Needs your estimate',
  needs_review: 'Needs your review',
  changes_requested: 'Changes requested',
  ready_to_convert: 'Ready to turn into tasks',
  unread_message: 'Unread message',
  needs_reply: 'Needs your reply',
  awaiting_decision: 'Waiting for a decision',
  awaiting_estimate_approval: 'Waiting for estimate approval',
  awaiting_information: 'Waiting for information',
  awaiting_reply: 'Waiting for a reply',
  quote_sent: 'Quote sent',
};

interface WaitingPanelProps {
  organizationId: string;
  organizationName: string;
}

/** Open items for this client, split by who has to act next. */
export const WaitingPanel = ({ organizationId, organizationName }: WaitingPanelProps) => {
  const { t } = useTranslation(HUB_NS);
  const query = useGetPortalInboxQuery({ client_id: organizationId });
  const items = query.currentData?.body?.items ?? [];

  const sides: Array<{ side: InboxSide; title: string; empty: string }> = [
    {
      side: 'you',
      title: t('waiting.you', { defaultValue: 'Waiting on you' }),
      empty: t('waiting.youEmpty', {
        name: organizationName,
        defaultValue: 'Nothing is waiting on you for {{name}}.',
      }),
    },
    {
      side: 'client',
      title: t('waiting.client', { defaultValue: 'Waiting on the client' }),
      empty: t('waiting.clientEmpty', {
        name: organizationName,
        defaultValue: 'Nothing is waiting on {{name}}.',
      }),
    },
  ];

  return (
    <Flex vertical gap={16}>
      {sides.map(({ side, title, empty }) => {
        const own = items.filter(item => item.side === side);
        return (
          <section key={side} aria-label={title}>
            <Card
              size="small"
              title={own.length > 0 ? `${title} · ${own.length}` : title}
              extra={
                <Link to={inboxPath(organizationId)}>
                  {t('waiting.openInbox', { defaultValue: 'Open inbox' })}
                </Link>
              }
            >
              <SectionState
                isLoading={query.isLoading || (query.isFetching && !query.currentData)}
                isError={query.isError}
                isEmpty={own.length === 0}
                errorText={t('waiting.error', {
                  defaultValue: 'The waiting items could not be loaded.',
                })}
                emptyText={empty}
                onRetry={() => query.refetch()}
              >
                <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {own.slice(0, ITEMS_PER_SIDE).map(item => (
                    <WaitingItem key={`${item.type}-${item.id}`} item={item} />
                  ))}
                </ul>
                {own.length > ITEMS_PER_SIDE && (
                  <Link to={inboxPath(organizationId)}>
                    {t('waiting.more', {
                      count: own.length - ITEMS_PER_SIDE,
                      defaultValue: '{{count}} more in the inbox',
                    })}
                  </Link>
                )}
              </SectionState>
            </Card>
          </section>
        );
      })}
    </Flex>
  );
};

const WaitingItem = ({ item }: { item: InboxItem }) => {
  const { t, i18n } = useTranslation(HUB_NS);
  const { token } = theme.useToken();
  const isAdmin = useIsPortalAdmin();
  const meta = [
    t(`waiting.type.${item.type}`, { defaultValue: TYPE_LABELS[item.type] }),
    t(`waiting.reason.${item.reason}`, { defaultValue: REASON_LABELS[item.reason] }),
    item.ref,
    item.project_name ? decodeHtmlEntities(item.project_name) : null,
    formatRelativeTime(item.updated_at, i18n.language),
  ].filter(Boolean);

  return (
    <li>
      <Link
        to={inboxItemPath(item, isAdmin)}
        style={{ display: 'block', padding: '8px 0', color: token.colorText }}
      >
        <Flex align="center" gap={10}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: 'block', fontSize: 13, fontWeight: 600 }}>
              {decodeHtmlEntities(item.title)}
            </span>
            {item.excerpt && (
              <Typography.Text ellipsis style={{ display: 'block', fontSize: 12.5 }}>
                {decodeHtmlEntities(item.excerpt)}
              </Typography.Text>
            )}
            <span style={{ display: 'block', fontSize: 11.5, color: token.colorTextSecondary }}>
              {meta.join(' · ')}
            </span>
          </span>
          <RightOutlined aria-hidden style={{ color: token.colorTextTertiary }} />
        </Flex>
      </Link>
    </li>
  );
};
