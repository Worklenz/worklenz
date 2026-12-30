import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  AuditOutlined,
  Button,
  Card,
  CheckCircleOutlined,
  FileDoneOutlined,
  Flex,
  MessageOutlined,
  RightOutlined,
  Skeleton,
  SwapOutlined,
  Tag,
  Typography,
  theme,
} from '@/shared/antd-imports';
import {
  useGetApprovalsQuery,
  useGetChangeRequestsQuery,
  useGetThreadsQuery,
} from '@/store/api-v2';
import { useClientAccess } from '@/hooks/useClientAccess';
import { DueTag } from '@/components/v2';
import type { ClientDashboardV2 } from '@/types/v2';
import { buildDecisionItems, type DecisionItem, type DecisionItemKind } from './decisionItems';

interface NeedsYourDecisionProps {
  dashboard: ClientDashboardV2;
}

const KIND_ICONS: Record<DecisionItemKind, React.ReactNode> = {
  approval: <AuditOutlined />,
  change_request: <SwapOutlined />,
  message: <MessageOutlined />,
  invoice: <FileDoneOutlined />,
};

/**
 * First section on Home (desktop and phone): approvals, change requests waiting for info,
 * unread messages, and unpaid invoice balance (only when invoicesVisible is true).
 * Someone who cannot approve still sees awaiting approvals, worded neutrally.
 */
export const NeedsYourDecision = ({ dashboard }: NeedsYourDecisionProps) => {
  const { t, i18n } = useTranslation();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const { can, invoicesVisible } = useClientAccess();

  const approvalsQuery = useGetApprovalsQuery();
  const changeRequestsQuery = useGetChangeRequestsQuery();
  const threadsQuery = useGetThreadsQuery();

  const isLoading = approvalsQuery.isLoading || changeRequestsQuery.isLoading || threadsQuery.isLoading;
  const hasError = approvalsQuery.isError || changeRequestsQuery.isError || threadsQuery.isError;

  const retryFailed = () => {
    if (approvalsQuery.isError) void approvalsQuery.refetch();
    if (changeRequestsQuery.isError) void changeRequestsQuery.refetch();
    if (threadsQuery.isError) void threadsQuery.refetch();
  };

  const items = buildDecisionItems({
    dashboard,
    approvals: approvalsQuery.data ?? [],
    changeRequests: changeRequestsQuery.data ?? [],
    threads: threadsQuery.data ?? [],
    invoicesVisible,
    locale: i18n.language,
  });

  const hasActionable = items.some(item => item.isTheirDecision);
  const heading =
    items.length > 0 && !hasActionable
      ? t('home.waitingOnOthersTitle', { defaultValue: 'Waiting on your team' })
      : t('home.needsDecisionTitle', { defaultValue: 'Needs your decision' });

  const renderBadge = (item: DecisionItem) => {
    if (item.kind === 'approval') {
      if (item.isTheirDecision) {
        return <Tag color="orange" style={{ marginInlineEnd: 0 }}>{t('home.badge.approval', { defaultValue: 'Approve' })}</Tag>;
      }
      return <Tag style={{ marginInlineEnd: 0 }}>{t('home.badge.awaitingApproval', { defaultValue: 'Awaiting approval' })}</Tag>;
    }
    if (item.kind === 'change_request') {
      return <Tag color="red" style={{ marginInlineEnd: 0 }}>{t('home.badge.reply', { defaultValue: 'Reply' })}</Tag>;
    }
    if (item.kind === 'message') {
      return <Tag color="blue" style={{ marginInlineEnd: 0 }}>{t('home.badge.unread', { defaultValue: 'Unread' })}</Tag>;
    }
    return <Tag color="volcano" style={{ marginInlineEnd: 0 }}>{t('home.badge.invoiceDue', { defaultValue: 'Due' })}</Tag>;
  };

  const renderSubtitle = (item: DecisionItem): string => {
    if (item.kind === 'invoice') {
      return t('home.invoiceBalanceSubtitle', { defaultValue: 'Unpaid invoices balance' });
    }
    if (item.kind === 'message' && !item.subtitle) {
      return t('discussions.generalTitle', { defaultValue: 'General conversation' });
    }
    if (item.kind === 'approval' && !item.isTheirDecision) {
      return item.approverName
        ? t('home.waitingForApprover', {
            name: item.approverName,
            defaultValue: 'Waiting for {{name}}',
          })
        : item.subtitle;
    }
    return item.subtitle;
  };

  return (
    <section
      aria-label={heading}
      style={{ marginBottom: 20 }}
    >
      <Flex align="center" gap={8} style={{ marginBottom: 10 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>
          {heading}
        </Typography.Title>
        {items.length > 0 && (
          <Tag color={hasActionable ? 'orange' : undefined} style={{ marginInlineEnd: 0 }}>
            {items.length}
          </Tag>
        )}
      </Flex>

      {hasError && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 10 }}
          message={t('home.partialLoadError', { defaultValue: 'Some items could not be loaded.' })}
          action={
            <Button size="small" onClick={retryFailed}>
              {t('error.retry', { defaultValue: 'Try again' })}
            </Button>
          }
        />
      )}

      {isLoading ? (
        <Card size="small">
          <Skeleton active paragraph={{ rows: 2 }} title={false} />
        </Card>
      ) : items.length === 0 && !hasError ? (
        <Card
          size="small"
          style={{
            borderRadius: token.borderRadiusLG,
            background: token.colorBgContainer,
          }}
        >
          <Flex align="center" gap={12} style={{ padding: '4px 2px' }}>
            <CheckCircleOutlined
              aria-hidden
              style={{ fontSize: 22, color: token.colorSuccess, flexShrink: 0 }}
            />
            <Flex vertical gap={2} style={{ minWidth: 0 }}>
              <Typography.Text strong>
                {t('home.caughtUpTitle', { defaultValue: "You're all caught up" })}
              </Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                {can.approve
                  ? t('home.caughtUpBody', { defaultValue: 'Nothing needs your decision right now.' })
                  : t('home.caughtUpBodyReadOnly', { defaultValue: 'Nothing is waiting for you right now.' })}
              </Typography.Text>
            </Flex>
          </Flex>
        </Card>
      ) : items.length === 0 ? null : (
        <Card
          size="small"
          styles={{ body: { padding: 0 } }}
          style={{ borderRadius: token.borderRadiusLG, overflow: 'hidden' }}
        >
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {items.map((item, index) => (
              <li
                key={item.key}
                style={{
                  borderTop: index === 0 ? 'none' : `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <button
                  type="button"
                  onClick={() => navigate(item.to)}
                  className="portal-brand-hover"
                  style={{
                    width: '100%',
                    minHeight: 56,
                    padding: '12px 14px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    border: 'none',
                    background: 'transparent',
                    color: token.colorText,
                    textAlign: 'start',
                    cursor: 'pointer',
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      width: 32,
                      height: 32,
                      borderRadius: 8,
                      background: token.colorFillTertiary,
                      color: token.colorTextSecondary,
                      flexShrink: 0,
                      fontSize: 16,
                    }}
                  >
                    {KIND_ICONS[item.kind]}
                  </span>
                  <Flex vertical gap={4} style={{ flex: 1, minWidth: 0 }}>
                    <Typography.Text strong style={{ fontSize: 14, lineHeight: 1.35, overflowWrap: 'anywhere' }}>
                      {item.title}
                    </Typography.Text>
                    <Flex align="center" gap={6} wrap="wrap">
                      {renderBadge(item)}
                      {item.dueDate && <DueTag date={item.dueDate} />}
                      <Typography.Text type="secondary" style={{ fontSize: 12, overflowWrap: 'anywhere' }}>
                        {renderSubtitle(item)}
                      </Typography.Text>
                    </Flex>
                  </Flex>
                  <RightOutlined aria-hidden style={{ fontSize: 12, color: token.colorTextTertiary, flexShrink: 0 }} />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
};
