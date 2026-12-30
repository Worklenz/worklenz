import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { CheckOutlined } from '@ant-design/icons';
import { Button, Descriptions, Flex, Typography, message, theme } from '@/shared/antd-imports';
import { useMarkThreadDoneMutation } from '@/api/client-portal/portal-board-api';
import { useGetThreadQuery } from '@/api/client-portal/portal-workflow-api';
import { useIsPortalAdmin } from '@/components/client-portal/v2/portal-staff-access';
import type { InboxItem } from '@/types/client-portal/v2/inbox';
import type { ShareLinkTargetType } from '@/types/client-portal/v2/share';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { ApprovalDetailModal } from '../approvals/ApprovalDetailModal';
import { ChangeRequestDetailModal } from '../change-requests/ChangeRequestDetailModal';
import { ThreadView } from '../discussions/ThreadView';
import { PORTAL_ROOT } from '../portal-paths';
import { NudgeBar } from '../share/NudgeBar';
import { REASON_COPY } from './inbox-copy';
import type { InboxSelection } from './inbox-params';

interface InboxDetailProps {
  selection: InboxSelection;
  /** The list row for the selection; missing once the item leaves the open list. */
  item?: InboxItem;
  /** Called once a conversation was marked as done and is leaving the list. */
  onDone: (selection: InboxSelection) => void;
}

const toNudgeTargetType = (type: InboxItem['type']): ShareLinkTargetType | null => {
  if (type === 'approval') return 'approval';
  if (type === 'change_request') return 'change_request';
  if (type === 'message') return 'thread';
  return null;
};

/** The selected item, using the same detail view as its own page. */
export const InboxDetail = ({ selection, item, onDone }: InboxDetailProps) => {
  const { token } = theme.useToken();
  const nudgeTargetType = item?.side === 'client' ? toNudgeTargetType(item.type) : null;

  const nudgeHeader =
    nudgeTargetType && item ? (
      <div
        key={`nudge:${item.client_id}:${nudgeTargetType}:${item.id}`}
        style={{
          padding: '10px 20px',
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
          background: token.colorFillQuaternary,
        }}
      >
        <NudgeBar
          clientId={item.client_id}
          targetType={nudgeTargetType}
          targetId={item.id}
          itemLabel={decodeHtmlEntities(item.title)}
          clientName={decodeHtmlEntities(item.client_name)}
          lastNudge={item.last_nudge}
        />
      </div>
    ) : null;

  // Keyed by type and id so sibling elements never collide and drafts never carry over.
  let detailView: React.ReactNode;
  switch (selection.type) {
    case 'approval':
      detailView = (
        <ApprovalDetailModal
          key={`approval:${selection.id}`}
          embeddedId={selection.id}
          hideNudge={Boolean(nudgeHeader)}
        />
      );
      break;
    case 'change_request':
      detailView = (
        <ChangeRequestDetailModal
          key={`change_request:${selection.id}`}
          embeddedId={selection.id}
          hideNudge={Boolean(nudgeHeader)}
        />
      );
      break;
    case 'message':
      detailView = (
        <MessageDetail key={`message:${selection.id}`} threadId={selection.id} />
      );
      break;
    case 'quote':
      detailView = <QuoteSummary key={`quote:${selection.id}`} quoteId={selection.id} item={item} />;
      break;
  }

  const showDoneBar =
    item?.type === 'message' &&
    selection.type === 'message' &&
    item.id === selection.id &&
    item.side === 'you' &&
    Boolean(item.last_message_id);

  return (
    <>
      {nudgeHeader}
      {showDoneBar && item?.last_message_id && (
        <DoneBar
          key={`done:${item.id}`}
          threadId={item.id}
          messageId={item.last_message_id}
          onDone={() => onDone({ type: 'message', id: item.id })}
        />
      )}
      {detailView}
    </>
  );
};

interface DoneBarProps {
  threadId: string;
  /** The newest message listed: one that arrived since stays in the inbox. */
  messageId: string;
  onDone: () => void;
}

/** A client message waits here until someone replies; this is the way out when none is needed. */
const DoneBar = ({ threadId, messageId, onDone }: DoneBarProps) => {
  const { t } = useTranslation('client-portal-v2-inbox');
  const { token } = theme.useToken();
  const [markDone, { isLoading }] = useMarkThreadDoneMutation();

  const handleDone = async () => {
    try {
      await markDone({ threadId, messageId }).unwrap();
      onDone();
    } catch {
      message.error(t('done.failed', { defaultValue: 'Could not mark this as done. Please try again.' }));
    }
  };

  return (
    <Flex
      align="center"
      justify="space-between"
      gap={12}
      wrap="wrap"
      style={{
        padding: '10px 20px',
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorFillQuaternary,
      }}
    >
      <Typography.Text type="secondary">
        {t('done.hint', {
          defaultValue: 'This stays in the team inbox until someone replies. No reply needed?',
        })}
      </Typography.Text>
      <Button icon={<CheckOutlined />} loading={isLoading} onClick={handleDone}>
        {t('done.action', { defaultValue: 'Done' })}
      </Button>
    </Flex>
  );
};

const MessageDetail = ({ threadId }: { threadId: string }) => {
  // Always asks the server: showing a cached thread would not mark new messages as read. The request
  // itself refreshes the inbox and the badge.
  useGetThreadQuery(threadId, { refetchOnMountOrArgChange: true });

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
  const isAdmin = useIsPortalAdmin();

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
      {isAdmin && (
        <Button type="primary" onClick={() => navigate(`${PORTAL_ROOT}/quotes/${quoteId}`)}>
          {t('quote.open', { defaultValue: 'Open quote' })}
        </Button>
      )}
    </div>
  );
};
