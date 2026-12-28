import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Alert, Button, Flex, Typography } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import { mcpConnectionsApiService } from '@/api/mcp/mcp-connections.api.service';
import type { IMcpConnectionsPayload } from '@/types/mcp/mcp-oauth.types';
import logger from '@/utils/errorLogger';
import { IntegrationDetail, useIntegrationSource } from '../integration-center-context';
import type { IntegrationCenterEntry } from '../integration-center.types';

const MCP_ID = 'ai-assistants';
const SETTINGS_PATH = '/worklenz/settings/ai-assistants';
const BILLING_PATH = '/worklenz/admin-center/billing';

type McpStatus =
  { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: IMcpConnectionsPayload };

/** Hosted MCP. Connections belong to a user and are managed on the AI Assistants page. */
export function McpSource() {
  const { t } = useTranslation('settings/integrations');
  const navigate = useNavigate();
  const [status, setStatus] = useState<McpStatus>({ state: 'loading' });

  useEffect(() => {
    let isCurrent = true;
    mcpConnectionsApiService
      .list(true)
      .then(response => {
        if (!isCurrent) return;
        setStatus(
          response.done && response.body
            ? { state: 'ready', data: response.body }
            : { state: 'error' }
        );
      })
      .catch(error => {
        logger.error('Failed to load MCP connection status', error);
        if (isCurrent) setStatus({ state: 'error' });
      });
    return () => {
      isCurrent = false;
    };
  }, []);

  const data = status.state === 'ready' ? status.data : null;
  const isGuest = Boolean(data?.is_guest);
  const isPlanLocked = Boolean(data && !data.is_guest && !data.can_use_mcp);
  const connectionCount = data?.my_connections.length ?? 0;

  const base = {
    id: MCP_ID,
    name: t('aiAssistants.title', { defaultValue: 'AI Assistants (MCP)' }),
    badgeLabel: t('aiAssistants.betaTag', { defaultValue: 'BETA' }),
    description: t('aiAssistants.description', {
      defaultValue:
        'Connect Claude, ChatGPT, and other MCP-compatible AI assistants and manage active workspace access.',
    }),
    icon: <RobotOutlined />,
    category: 'ai-assistants',
    keywords: ['mcp', 'claude', 'chatgpt', 'ai'],
  };
  const entry: IntegrationCenterEntry =
    status.state === 'loading'
      ? { ...base, status: 'loading' }
      : status.state === 'error'
        ? { ...base, status: 'unknown' }
        : isGuest
          ? {
              ...base,
              status: 'locked',
              statusText: t('aiAssistants.guestUnavailable', {
                defaultValue: 'Not available to guests',
              }),
            }
          : isPlanLocked
            ? {
                ...base,
                status: 'locked',
                planLabel: t('aiAssistants.planRequired', {
                  defaultValue: 'Unavailable on this plan',
                }),
              }
            : connectionCount > 0
              ? {
                  ...base,
                  status: 'connected',
                  statusText: t('aiAssistants.connectionCount', {
                    defaultValue: 'Your connections: {{total}}',
                    total: connectionCount,
                  }),
                }
              : { ...base, status: 'available' };
  useIntegrationSource(MCP_ID, { entries: [entry] });

  const manageButton = (primary: boolean) => (
    <Button type={primary ? 'primary' : 'default'} onClick={() => navigate(SETTINGS_PATH)}>
      {t('aiAssistants.manageConnections', { defaultValue: 'Manage connections' })}
    </Button>
  );

  return (
    <IntegrationDetail id={MCP_ID}>
      <Flex vertical gap={16} align="flex-start">
        {isGuest ? (
          <Alert
            type="info"
            showIcon
            message={t('aiAssistants.guestUnavailable', {
              defaultValue: 'Not available to guests',
            })}
          />
        ) : isPlanLocked ? (
          <>
            <Typography.Text type="secondary">
              {t('aiAssistants.planRequiredDescription', {
                defaultValue:
                  'Hosted MCP is not available for this workspace or deployment. Core access is included on Free, Pro, and Business cloud plans.',
              })}
            </Typography.Text>
            <Flex gap={8} wrap="wrap">
              <Button type="primary" onClick={() => navigate(BILLING_PATH)}>
                {t('aiAssistants.viewPlans', { defaultValue: 'View plans' })}
              </Button>
              {/* Existing connections can still be reviewed and revoked. */}
              {manageButton(false)}
            </Flex>
          </>
        ) : (
          manageButton(true)
        )}
      </Flex>
    </IntegrationDetail>
  );
}
