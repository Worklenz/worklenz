import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Badge, Button, Flex, Spin, Tag, Typography } from 'antd';
import { LockOutlined, RobotOutlined } from '@ant-design/icons';
import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';
import { IntegrationTile } from '@/components/settings/integrations/IntegrationTile';
import { IMcpConnectionsPayload } from '@/types/mcp/mcp-oauth.types';
import logger from '@/utils/errorLogger';

const SETTINGS_PATH = '/worklenz/settings/ai-assistants';
const BILLING_PATH = '/worklenz/admin-center/billing';

interface McpIntegrationTileProps {
  title: string;
  description: string;
}

type McpStatus =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: IMcpConnectionsPayload };

/** Integration Center entry for hosted MCP. Connections are managed on the AI Assistants page. */
export const McpIntegrationTile = ({ title, description }: McpIntegrationTileProps) => {
  const { t } = useTranslation('settings/integrations');
  const navigate = useNavigate();
  const [status, setStatus] = useState<McpStatus>({ state: 'loading' });

  useEffect(() => {
    let isCurrent = true;
    const loadStatus = async () => {
      try {
        const response = await mcpConnectionsApiService.list(true);
        if (!isCurrent) return;
        setStatus(
          response.done && response.body
            ? { state: 'ready', data: response.body }
            : { state: 'error' }
        );
      } catch (error) {
        logger.error('Failed to load MCP connection status', error);
        if (isCurrent) setStatus({ state: 'error' });
      }
    };
    void loadStatus();
    return () => {
      isCurrent = false;
    };
  }, []);

  const data = status.state === 'ready' ? status.data : null;
  const isGuest = Boolean(data?.is_guest);
  const isPlanLocked = Boolean(data && !data.is_guest && !data.can_use_mcp);
  const connectionCount = data?.my_connections.length ?? 0;

  const renderStatus = () => {
    if (status.state === 'loading') {
      return (
        <Spin
          size="small"
          aria-label={t('aiAssistants.checkingStatus', { defaultValue: 'Checking status' })}
        />
      );
    }
    if (status.state === 'error') {
      return (
        <Typography.Text type="secondary">
          {t('aiAssistants.statusUnavailable', { defaultValue: 'Status unavailable' })}
        </Typography.Text>
      );
    }
    if (isGuest) {
      return (
        <Tag icon={<LockOutlined aria-hidden="true" />}>
          {t('aiAssistants.guestUnavailable', { defaultValue: 'Not available to guests' })}
        </Tag>
      );
    }
    if (isPlanLocked) {
      return (
        <Tag icon={<LockOutlined aria-hidden="true" />} color="gold">
          {t('aiAssistants.planRequired', { defaultValue: 'Business plan' })}
        </Tag>
      );
    }
    return (
      <Badge
        status={connectionCount > 0 ? 'success' : 'default'}
        text={
          connectionCount > 0
            ? t('aiAssistants.connectionCount', {
                defaultValue: 'Your connections: {{total}}',
                total: connectionCount,
              })
            : t('aiAssistants.notConnected', { defaultValue: 'Not connected' })
        }
      />
    );
  };

  return (
    <IntegrationTile
      icon={<RobotOutlined />}
      title={title}
      extra={renderStatus()}
      // A locked tile carries its own buttons, so the card itself must not be one.
      onOpenDetails={isPlanLocked ? undefined : () => navigate(SETTINGS_PATH)}
    >
      <Typography.Paragraph style={{ marginBottom: 0 }}>{description}</Typography.Paragraph>
      {isPlanLocked && (
        <>
          <Typography.Text type="secondary">
            {t('aiAssistants.planRequiredDescription', {
              defaultValue: 'Connecting AI assistants requires a Business plan.',
            })}
          </Typography.Text>
          <Flex gap={8} wrap="wrap">
            <Button type="primary" onClick={() => navigate(BILLING_PATH)}>
              {t('aiAssistants.viewPlans', { defaultValue: 'View plans' })}
            </Button>
            {/* Existing connections can still be reviewed and revoked. */}
            <Button onClick={() => navigate(SETTINGS_PATH)}>
              {t('aiAssistants.manageConnections', { defaultValue: 'Manage connections' })}
            </Button>
          </Flex>
        </>
      )}
    </IntegrationTile>
  );
};
