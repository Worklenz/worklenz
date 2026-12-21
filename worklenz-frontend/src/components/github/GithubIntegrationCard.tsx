import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Flex,
  Popconfirm,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import {
  CheckCircleOutlined,
  GithubOutlined,
  LockOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import { githubApiService, IGithubStatus } from '@/api/github/github.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_integration_connect_click,
  evt_integration_disconnect,
} from '@/shared/worklenz-analytics-events';
import logger from '@/utils/errorLogger';
import { useGithubInstallResult } from './useGithubInstallResult';
import { GithubSyncStatusDrawer } from './GithubSyncStatusDrawer';
import { IntegrationTile } from '@/components/settings/integrations/IntegrationTile';
import { useIsInIntegrationDetail } from '@/components/integration-center/integration-center-context';

export interface GithubConnectionState {
  loading: boolean;
  failed: boolean;
  status: IGithubStatus | null;
}

interface GithubIntegrationCardProps {
  /** Reports the team connection state, e.g. to the Integration Center list. */
  onStatusChange?: (state: GithubConnectionState) => void;
}

/** Team-level GitHub connection card for Settings > Integrations. */
export const GithubIntegrationCard = ({ onStatusChange }: GithubIntegrationCardProps = {}) => {
  const isInDetail = useIsInIntegrationDetail();
  const { t } = useTranslation('github-integration');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const [messageApi, contextHolder] = message.useMessage();
  const { token } = theme.useToken();

  const [status, setStatus] = useState<IGithubStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [isSyncOpen, setIsSyncOpen] = useState(false);

  const loadStatus = useCallback(async () => {
    setIsLoading(true);
    setLoadFailed(false);
    try {
      const response = await githubApiService.getStatus();
      setStatus(response.body);
    } catch (error) {
      logger.error('Failed to load GitHub status', error);
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useGithubInstallResult(messageApi);

  useEffect(() => {
    onStatusChange?.({ loading: isLoading, failed: loadFailed, status });
  }, [onStatusChange, isLoading, loadFailed, status]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleConnect = async () => {
    trackMixpanelEvent(evt_integration_connect_click, { integration: 'github' });
    setIsConnecting(true);
    try {
      const response = await githubApiService.getInstallUrl();
      if (response.done && response.body?.url) {
        window.location.assign(response.body.url);
        return;
      }
      messageApi.error(
        t('errors.connectFailed', { defaultValue: 'Could not connect GitHub. Please try again.' })
      );
    } catch (error) {
      logger.error('Failed to start GitHub install', error);
      messageApi.error(
        t('errors.connectFailed', { defaultValue: 'Could not connect GitHub. Please try again.' })
      );
    } finally {
      setIsConnecting(false);
    }
  };

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await githubApiService.refreshRepositories();
      await loadStatus();
      messageApi.success(t('messages.refreshed', { defaultValue: 'Repository list updated.' }));
    } catch (error) {
      logger.error('Failed to refresh GitHub repositories', error);
      messageApi.error(
        t('errors.refreshFailed', { defaultValue: 'Could not refresh repositories.' })
      );
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    try {
      const response = await githubApiService.disconnect();
      // Handled server errors come back as HTTP 200 with done: false.
      if (response?.done) {
        trackMixpanelEvent(evt_integration_disconnect, { integration: 'github' });
      }
      await loadStatus();
      messageApi.success(t('messages.disconnected', { defaultValue: 'GitHub disconnected.' }));
    } catch (error) {
      logger.error('Failed to disconnect GitHub', error);
      messageApi.error(
        t('errors.disconnectFailed', { defaultValue: 'Could not disconnect GitHub.' })
      );
    } finally {
      setIsDisconnecting(false);
    }
  };

  const renderBody = () => {
    if (isLoading) return <Skeleton active paragraph={{ rows: 3 }} />;

    if (loadFailed || !status) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('errors.loadFailed', { defaultValue: 'Could not load GitHub status.' })}
          action={
            <Button size="small" onClick={loadStatus}>
              {t('actions.retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      );
    }

    if (!status.configured) {
      return (
        <Flex vertical gap={12}>
          <Typography.Paragraph style={{ margin: 0 }}>
            {t('description', {
              defaultValue:
                'Link GitHub repositories to software projects to see branches, pull requests and commits on your issues.',
            })}
          </Typography.Paragraph>
          <Alert
            type="info"
            showIcon
            message={t('notConfigured.title', { defaultValue: 'Not configured' })}
            description={t('notConfigured.description', {
              defaultValue:
                'The GitHub App has not been set up for this Worklenz installation. Ask your administrator to configure it.',
            })}
          />
        </Flex>
      );
    }

    if (!status.connected || !status.integration) {
      return (
        <Flex vertical gap={16} style={{ flex: 1 }}>
          {!isInDetail && (
            <>
              <Badge
                status="default"
                text={t('center.notConnected', {
                  ns: 'settings/integrations',
                  defaultValue: 'Not connected',
                })}
              />
              <Typography.Paragraph style={{ margin: 0 }}>
                {t('description', {
                  defaultValue:
                    'Link GitHub repositories to software projects to see branches, pull requests and commits on your issues.',
                })}
              </Typography.Paragraph>
            </>
          )}
          <Tooltip
            title={
              status.can_manage
                ? undefined
                : t('connect.adminOnly', {
                    defaultValue: 'Only team owners and admins can connect GitHub.',
                  })
            }
          >
            <span style={{ marginTop: 'auto' }}>
              <Button
                type="primary"
                loading={isConnecting}
                disabled={!status.can_manage}
                onClick={handleConnect}
              >
                {t('connect', { ns: 'settings/integrations', defaultValue: 'Connect' })}
              </Button>
            </span>
          </Tooltip>
        </Flex>
      );
    }

    const { integration } = status;
    return (
      <Flex vertical gap={16}>
        <Flex align="center" gap={12}>
          <Avatar
            size={40}
            src={integration.account_avatar_url || undefined}
            icon={<GithubOutlined />}
          />
          <div style={{ minWidth: 0 }}>
            <Flex align="center" gap={8} wrap>
              <Typography.Text strong ellipsis>
                {integration.account_login}
              </Typography.Text>
              {integration.status === 'suspended' ? (
                <Tag color="warning">{t('status.suspended', { defaultValue: 'Suspended' })}</Tag>
              ) : (
                <Tag color="success" icon={<CheckCircleOutlined />}>
                  {t('status.connected', { defaultValue: 'Connected' })}
                </Tag>
              )}
            </Flex>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t('repositoryCount', {
                count: integration.repository_count,
                defaultValue: '{{count}} repositories available',
              })}
            </Typography.Text>
          </div>
        </Flex>

        <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 13 }}>
          {t('connectedHint', {
            defaultValue:
              'Open a software project, then go to Settings > Integrations to link repositories.',
          })}
        </Typography.Paragraph>

        {status.can_manage && (
          <Flex justify="space-between" align="center" gap={8} wrap>
            <Space wrap>
              <Button icon={<ReloadOutlined />} loading={isRefreshing} onClick={handleRefresh}>
                {t('actions.refresh', { defaultValue: 'Refresh repositories' })}
              </Button>
              <Button onClick={() => setIsSyncOpen(true)}>
                {t('sync.button', { defaultValue: 'Sync status' })}
              </Button>
            </Space>
            <Popconfirm
              title={t('disconnect.title', { defaultValue: 'Disconnect GitHub?' })}
              description={t('disconnect.description', {
                defaultValue:
                  'Syncing will pause. Existing links and history are kept and resume if you reconnect.',
              })}
              okText={t('disconnect.confirm', { defaultValue: 'Disconnect' })}
              cancelText={t('actions.cancel', { defaultValue: 'Cancel' })}
              okButtonProps={{ danger: true, loading: isDisconnecting }}
              onConfirm={handleDisconnect}
            >
              <Button danger type="text">
                {t('disconnect.button', { defaultValue: 'Disconnect' })}
              </Button>
            </Popconfirm>
          </Flex>
        )}
      </Flex>
    );
  };

  return (
    <>
      {contextHolder}
      <GithubSyncStatusDrawer open={isSyncOpen} onClose={() => setIsSyncOpen(false)} />
      <IntegrationTile
        icon={<GithubOutlined />}
        title={t('title', { defaultValue: 'GitHub' })}
        extra={
          !status?.can_manage && status?.configured && !isLoading ? (
            <Space size={4} style={{ color: token.colorTextTertiary, fontSize: 12 }}>
              <LockOutlined aria-hidden />
              {t('viewOnly', { defaultValue: 'View only' })}
            </Space>
          ) : null
        }
      >
        {renderBody()}
      </IntegrationTile>
    </>
  );
};

export default GithubIntegrationCard;
