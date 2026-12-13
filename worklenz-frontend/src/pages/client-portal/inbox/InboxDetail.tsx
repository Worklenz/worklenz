import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button, Descriptions, Typography } from '@/shared/antd-imports';
import { clientPortalApi } from '@/api/client-portal/client-portal-api';
import { useGetThreadQuery } from '@/api/client-portal/portal-workflow-api';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import type { InboxItem } from '@/types/client-portal/v2/inbox';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { ApprovalDetailModal } from '../approvals/ApprovalDetailModal';
import { ChangeRequestDetailModal } from '../change-requests/ChangeRequestDetailModal';
import { ThreadView } from '../discussions/ThreadView';
import { PORTAL_ROOT } from '../portal-paths';
import { REASON_COPY } from './inbox-copy';
import type { InboxSelection } from './inbox-params';

interface InboxDetailProps {
  selection: InboxSelection;
  /** The list row for the selection; missing once the item leaves the open list. */
  item?: InboxItem;
}

/** The selected item, using the same detail view as its own page. */
export const InboxDetail = ({ selection, item }: InboxDetailProps) => {
  // Keyed by id so drafts typed for one item never carry over to the next.
  switch (selection.type) {
    case 'approval':
      return <ApprovalDetailModal key={selection.id} embeddedId={selection.id} />;
    case 'change_request':
      return <ChangeRequestDetailModal key={selection.id} embeddedId={selection.id} />;
    case 'message':
      return (
        <MessageDetail
          key={selection.id}
          threadId={selection.id}
          isUnread={item?.reason === 'unread_message'}
        />
      );
    case 'quote':
      return <QuoteSummary quoteId={selection.id} item={item} />;
  }
};

const MessageDetail = ({ threadId, isUnread }: { threadId: string; isUnread: boolean }) => {
  const dispatch = useAppDispatch();
  const isLoaded = Boolean(useGetThreadQuery(threadId).data?.body);

  // Loading the thread marks it read on the server; refresh the inbox and the sidebar badge to match.
  useEffect(() => {
    if (isLoaded && isUnread) {
      dispatch(clientPortalApi.util.invalidateTags(['PortalCounts', 'PortalInbox', 'Threads']));
    }
  }, [dispatch, threadId, isLoaded, isUnread]);

  return (
    <div style={{ height: 'calc(100vh - 260px)', minHeight: 420 }}>
      <ThreadView threadId={threadId} />
    </div>
  );
};

/** Quotes have no embeddable view yet, so this summarizes the row and opens the quote itself. */
const QuoteSummary = ({ quoteId, item }: { quoteId: string; item?: InboxItem }) => {
  const { t } = useTranslation('client-portal-v2-inbox');
  const navigate = useNavigate();

  return (
    <div style={{ padding: 20 }}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {t('type.quote', { defaultValue: 'Quote' })}
        {item?.ref ? ` ${item.ref}` : ''}
      </Typography.Text>
      <Typography.Title level={4} style={{ marginTop: 4, overflowWrap: 'anywhere' }}>
        {item
          ? decodeHtmlEntities(item.title)
          : t('quote.fallbackTitle', { defaultValue: 'Quote details' })}
      </Typography.Title>
      {item && (
        <Descriptions
          size="small"
          column={1}
          bordered
          style={{ marginBottom: 16 }}
          items={[
            {
              key: 'client',
              label: t('quote.client', { defaultValue: 'Client' }),
              children: decodeHtmlEntities(item.client_name),
            },
            ...(item.project_name
              ? [
                  {
                    key: 'project',
                    label: t('quote.project', { defaultValue: 'Project' }),
                    children: decodeHtmlEntities(item.project_name),
                  },
                ]
              : []),
            {
              key: 'status',
              label: t('quote.status', { defaultValue: 'Status' }),
              children: t(REASON_COPY[item.reason].key, {
                defaultValue: REASON_COPY[item.reason].defaultValue,
              }),
            },
          ]}
        />
      )}
      {item?.excerpt && (
        <Typography.Paragraph>{decodeHtmlEntities(item.excerpt)}</Typography.Paragraph>
      )}
      <Button type="primary" onClick={() => navigate(`${PORTAL_ROOT}/quotes/${quoteId}`)}>
        {t('quote.open', { defaultValue: 'Open quote' })}
      </Button>
    </div>
  );
};
