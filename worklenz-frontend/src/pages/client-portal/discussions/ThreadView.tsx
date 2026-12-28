import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeftOutlined,
  CheckSquareOutlined,
  ContainerOutlined,
  EyeInvisibleOutlined,
  FileTextOutlined,
  FolderOutlined,
  MessageOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { Alert, Button, Flex, Result, Typography, theme } from '@/shared/antd-imports';
import {
  useGetClientThreadOptionsQuery,
  useGetThreadOptionsQuery,
  useGetThreadQuery,
} from '@/api/client-portal/portal-workflow-api';
import { PortalLoader, StatusTag } from '@/components/client-portal/v2';
import type { ThreadContextType } from '@/types/client-portal/v2';
import { ThreadComposer } from './ThreadComposer';
import { ThreadMessages } from './ThreadMessages';
import { decodeHtmlEntities } from '@/utils/html-entities';

interface ThreadViewProps {
  threadId: string;
  /** Set on narrow screens, where the thread replaces the list instead of sitting beside it. */
  onBack?: () => void;
}

const CONTEXT_ICONS: Record<ThreadContextType, ReactNode> = {
  client: <MessageOutlined />,
  project: <FolderOutlined />,
  task: <CheckSquareOutlined />,
  file: <FileTextOutlined />,
  approval: <ContainerOutlined />,
  change_request: <SwapOutlined />,
};

/** One conversation: what it is about, every message, and the composer. Opening it marks it read. */
export const ThreadView = ({ threadId, onBack }: ThreadViewProps) => {
  const { t } = useTranslation('client-portal-v2-discussions');
  const { token } = theme.useToken();

  const threadQuery = useGetThreadQuery(threadId);
  const thread = threadQuery.data?.body;
  const isGeneral = thread ? thread.context.type === 'client' || !thread.project_id : false;

  const projectOptionsQuery = useGetThreadOptionsQuery(thread?.project_id ? { projectId: thread.project_id, threadId } : '', {
    skip: !thread || isGeneral || !thread.project_id,
  });
  const clientOptionsQuery = useGetClientThreadOptionsQuery(thread?.organization_id ?? '', {
    skip: !thread || !isGeneral || !thread.organization_id,
  });
  const optionsQuery = isGeneral ? clientOptionsQuery : projectOptionsQuery;

  if (threadQuery.isLoading) {
    return (
      <div style={{ padding: 16 }} aria-busy="true">
        <PortalLoader />
      </div>
    );
  }

  if (threadQuery.isError || !thread) {
    const isNotFound = (threadQuery.error as { status?: number } | undefined)?.status === 404;
    return (
      <Flex vertical style={{ height: '100%' }}>
        {onBack && (
          <Flex style={{ padding: '12px 16px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
            <Button
              size="small"
              type="text"
              icon={<ArrowLeftOutlined />}
              onClick={onBack}
              aria-label={t('thread.back', { defaultValue: 'Back to discussions' })}
            />
          </Flex>
        )}
        <Flex align="center" justify="center" style={{ flex: 1 }}>
          <Result
            status={isNotFound ? '404' : 'error'}
            title={
              isNotFound
                ? t('thread.notFound', { defaultValue: 'Discussion not available' })
                : t('thread.loadFailed', { defaultValue: 'Could not load this discussion' })
            }
            subTitle={
              isNotFound
                ? t('thread.notFoundDescription', {
                    defaultValue: 'This discussion does not exist or you no longer have access to it.',
                  })
                : undefined
            }
            extra={
              !isNotFound && (
                <Button type="primary" onClick={() => threadQuery.refetch()}>
                  {t('retry', { defaultValue: 'Retry' })}
                </Button>
              )
            }
          />
        </Flex>
      </Flex>
    );
  }

  const topicLabel = isGeneral
    ? t('thread.generalLabel', { defaultValue: 'General conversation' })
    : decodeHtmlEntities(thread.context.label);
  const metaParts = [
    decodeHtmlEntities(thread.organization_name),
    thread.project_name ? decodeHtmlEntities(thread.project_name) : null,
  ].filter(Boolean);

  return (
    <Flex vertical style={{ height: '100%', minHeight: 0 }}>
      <Flex
        align="center"
        justify="space-between"
        gap={10}
        wrap="wrap"
        style={{ padding: '12px 16px', borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Flex align="center" gap={10} style={{ minWidth: 0 }}>
          {onBack && (
            <Button
              size="small"
              type="text"
              icon={<ArrowLeftOutlined />}
              onClick={onBack}
              aria-label={t('thread.back', { defaultValue: 'Back to discussions' })}
            />
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
              <span aria-hidden>{CONTEXT_ICONS[thread.context.type]}</span>
              <span style={{ overflowWrap: 'anywhere' }}>{topicLabel}</span>
            </div>
            <Flex align="center" gap={4} wrap="wrap" style={{ fontSize: 11, color: token.colorTextTertiary, marginTop: 2 }}>
              <Typography.Text
                type="secondary"
                style={{ fontSize: 11 }}
                copyable={{
                  text: thread.ref_no,
                  tooltips: [
                    t('thread.copyRef', { defaultValue: 'Copy discussion ID' }),
                    t('thread.copiedRef', { defaultValue: 'Copied' }),
                  ],
                }}
              >
                {thread.ref_no}
              </Typography.Text>
              <span aria-hidden>·</span>
              <span>{metaParts.join(' · ')}</span>
            </Flex>
          </div>
        </Flex>
        {thread.hidden_from_client && (
          <StatusTag tone="red" icon={<EyeInvisibleOutlined />}>
            {thread.client_changed
              ? t('thread.clientChangedTag', {
                  defaultValue: 'Hidden from the client: the project is no longer theirs',
                })
              : t('thread.hiddenTag', { defaultValue: 'Hidden from the client: the linked item is Internal Only' })}
          </StatusTag>
        )}
      </Flex>

      <ThreadMessages messages={thread.messages} threadId={thread.id} />

      {optionsQuery.isError && (
        <Alert
          type="warning"
          showIcon
          style={{ margin: '0 16px 8px' }}
          message={t('thread.audienceUnavailable', {
            defaultValue: 'The list of people could not be loaded, so mentions are unavailable.',
          })}
        />
      )}
      <ThreadComposer
        key={thread.id}
        threadId={thread.id}
        projectId={thread.project_id}
        isGeneral={isGeneral}
        internalOnly={thread.client_changed}
        audience={optionsQuery.data?.body?.mentions ?? []}
        members={optionsQuery.data?.body?.members ?? []}
      />
    </Flex>
  );
};
