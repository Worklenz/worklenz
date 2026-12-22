import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Alert, Button, Modal, Form, message } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';

import {
  slackApiService,
  type ISlackChannelConfig,
  type ISlackChannel,
} from '@/api/slack/slack.api.service';
import { useAuthService } from '@/hooks/useAuth';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_integration_connect_success,
  evt_integration_disconnect,
  evt_slack_channel_add,
  evt_slack_channel_remove,
} from '@/shared/worklenz-analytics-events';
import { canUseFeature } from '@/utils/subscription-utils';

import {
  SlackConnectedCard,
  SlackDisconnectedCard,
  SlackManageModal,
  SlackChannelFormModal,
} from './slack';
import logger from '@/utils/errorLogger';
import { useSlackWorkspaceConnect } from './slack/useSlackWorkspaceConnect';

// Local type definitions
interface Project {
  id: string;
  name: string;
  key?: string;
}

interface ChannelFormValues {
  projectId: string;
  slackChannelId: string;
  notificationTypes: string[];
  autoJoin?: boolean;
}

interface ApiResponse<T> {
  body?: {
    data?: T;
  };
}

export interface SlackConnectionState {
  hasBusinessAccess: boolean;
  /** Null until the first status check finishes. */
  connected: boolean | null;
  /** True when the last status check failed, so the connection is unknown. */
  statusFailed?: boolean;
  workspaceName?: string;
  activeChannelCount: number;
}

interface SlackIntegrationProps {
  /** Reports the team connection state, e.g. to the Integration Center list. */
  onStatusChange?: (state: SlackConnectionState) => void;
}

export function SlackIntegration({ onStatusChange }: SlackIntegrationProps = {}) {
  const { t } = useTranslation('settings/slack-integration');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const [messageApi, contextHolder] = message.useMessage();
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const hasBusinessAccess = useMemo(
    () => canUseFeature(currentSession, 'slack_integration'),
    [currentSession]
  );
  const [isConnected, setIsConnected] = useState(false);
  const [hasCheckedConnection, setHasCheckedConnection] = useState(false);
  const [hasStatusError, setHasStatusError] = useState(false);
  const [isRetryingStatus, setIsRetryingStatus] = useState(false);
  const [workspace, setWorkspace] = useState<{
    id: string;
    name: string;
    team_id: string;
    is_active: boolean;
  } | null>(null);
  const [channels, setChannels] = useState<ISlackChannelConfig[]>([]);
  const [availableChannels, setAvailableChannels] = useState<ISlackChannel[]>([]);
  const [manageModalVisible, setManageModalVisible] = useState(false);
  const [addModalVisible, setAddModalVisible] = useState(false);
  const [editingChannel, setEditingChannel] = useState<ISlackChannelConfig | null>(null);
  const [form] = Form.useForm<ChannelFormValues>();

  useEffect(() => {
    const initialize = async () => {
      // Check for OAuth callback params first
      const params = new URLSearchParams(window.location.search);
      const slackStatus = params.get('slack');

      // If opened in popup window (from OAuth), close it automatically
      const isPopup = window.opener && window.opener !== window;

      if (slackStatus === 'success') {
        if (isPopup) {
          // Notify parent window and close popup immediately - don't make API calls
          window.opener?.postMessage({ type: 'SLACK_AUTH_SUCCESS' }, window.location.origin);
          window.close();
          return; // Exit early to prevent API calls
        } else {
          trackMixpanelEvent(evt_integration_connect_success, { integration: 'slack' });
          // Show success message in non-popup mode
          messageApi.success(
            t('connection.success', { defaultValue: 'Slack workspace connected successfully!' })
          );
          // Clean up URL params
          window.history.replaceState({}, '', window.location.pathname);
          // Update connection status
          await checkSlackConnection();
        }
      } else if (slackStatus === 'error') {
        if (isPopup) {
          window.opener?.postMessage({ type: 'SLACK_AUTH_ERROR' }, window.location.origin);
          window.close();
          return; // Exit early to prevent API calls
        } else {
          // Show error message in non-popup mode
          messageApi.error(
            t('connection.error', { defaultValue: 'Failed to connect Slack workspace' })
          );
          // Clean up URL params
          window.history.replaceState({}, '', window.location.pathname);
        }
      } else if (slackStatus === 'cancelled') {
        if (isPopup) {
          window.opener?.postMessage({ type: 'SLACK_AUTH_CANCELLED' }, window.location.origin);
          window.close();
          return; // Exit early to prevent API calls
        } else {
          // Show cancelled message in non-popup mode
          messageApi.info(
            t('connection.cancelled', { defaultValue: 'Slack installation cancelled' })
          );
          // Clean up URL params
          window.history.replaceState({}, '', window.location.pathname);
        }
      }

      // Only check connection if user has business access and NOT in popup
      if (hasBusinessAccess && !isPopup) {
        await Promise.all([checkSlackConnection(), loadChannelConfigurations()]);
      }
    };

    initialize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasBusinessAccess]);

  const activeChannelCount = channels.filter(channel => channel.isActive).length;
  useEffect(() => {
    onStatusChange?.({
      hasBusinessAccess,
      connected: hasBusinessAccess && !hasCheckedConnection ? null : isConnected,
      statusFailed: hasStatusError,
      workspaceName: workspace?.name,
      activeChannelCount,
    });
  }, [
    onStatusChange,
    hasBusinessAccess,
    hasCheckedConnection,
    hasStatusError,
    isConnected,
    workspace?.name,
    activeChannelCount,
  ]);

  // Memoized API calls
  // Only the latest status check may update the state, so an earlier request
  // that finishes late cannot overwrite a newer result.
  const statusRequestRef = useRef(0);
  const checkSlackConnection = useCallback(async () => {
    const request = ++statusRequestRef.current;
    try {
      const response = await slackApiService.getStatus();
      if (request !== statusRequestRef.current) return;
      setIsConnected(response.connected);
      setWorkspace(response.workspace || null);
      setHasStatusError(false);
      setHasCheckedConnection(true);

      if (response.connected) {
        await loadAvailableChannels();
      }
    } catch (error) {
      logger.error('Failed to check Slack connection', error);
      if (request !== statusRequestRef.current) return;
      setHasStatusError(true);
      setHasCheckedConnection(true);
    }
  }, []);

  const loadChannelConfigurations = useCallback(async () => {
    try {
      const configs = await slackApiService.getAllChannelConfigs();
      setChannels(configs);
    } catch (error) {
      logger.error('Failed to load channel configurations', error);
    }
  }, []);

  const loadAvailableChannels = useCallback(async () => {
    try {
      const channels = await slackApiService.getAvailableChannels();
      setAvailableChannels(channels);
    } catch (error) {
      logger.error('Failed to load available channels', error);
    }
  }, []);

  const { connect: handleConnect, connecting } = useSlackWorkspaceConnect(
    messageApi,
    checkSlackConnection
  );

  const handleDisconnect = useCallback(async () => {
    Modal.confirm({
      title: t('disconnect.title'),
      content: t('disconnect.content'),
      okText: t('disconnect.okText'),
      cancelText: t('cancel', { ns: 'common' }),
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const response = await slackApiService.disconnect();
          if (response?.done) {
            trackMixpanelEvent(evt_integration_disconnect, { integration: 'slack' });
          }
          // Drop any status check started before the disconnect.
          statusRequestRef.current += 1;
          setHasStatusError(false);
          setIsConnected(false);
          setWorkspace(null);
          setChannels([]);
          setAvailableChannels([]);
        } catch (error) {
          logger.error('Failed to disconnect Slack workspace', error);
        }
      },
    });
  }, [messageApi, t, trackMixpanelEvent]);

  const handleAddChannel = useCallback(
    async (values: ChannelFormValues) => {
      try {
        await slackApiService.createChannelConfig({ ...values, autoJoin: false });
        trackMixpanelEvent(evt_slack_channel_add, {
          project_id: values.projectId,
          notification_count: values.notificationTypes?.length ?? 0,
        });
        setAddModalVisible(false);
        form.resetFields();
        await loadChannelConfigurations();
      } catch (error) {
        logger.error('Failed to add channel configuration', error);
      }
    },
    [form, loadChannelConfigurations, trackMixpanelEvent]
  );

  const handleOpenEditModal = useCallback(
    (channel: ISlackChannelConfig) => {
      setEditingChannel(channel);
      form.setFieldsValue({
        projectId: channel.projectId,
        slackChannelId: channel.slackChannelId,
        notificationTypes: channel.notificationTypes || [],
      });
      setAddModalVisible(true);
    },
    [form]
  );

  const handleUpdateChannel = useCallback(
    async (values: ChannelFormValues) => {
      if (!editingChannel) return;

      try {
        // Upsert the channel config, keeping its on/off state.
        await slackApiService.createChannelConfig({
          ...values,
          autoJoin: false,
          keepActiveState: true,
        });
        setAddModalVisible(false);
        setEditingChannel(null);
        form.resetFields();
        await loadChannelConfigurations();
      } catch (error) {
        logger.error('Failed to update channel configuration', error);
      }
    },
    [editingChannel, form, loadChannelConfigurations, messageApi, t]
  );

  const handleModalClose = useCallback(() => {
    setAddModalVisible(false);
    setEditingChannel(null);
    form.resetFields();
  }, [form]);

  const handleReactivateChannel = useCallback(
    async (channelId: string) => {
      try {
        await slackApiService.reactivateChannelConfig(channelId);
        await loadChannelConfigurations();
      } catch (error) {
        logger.error('Failed to reactivate channel configuration', error);
      }
    },
    [loadChannelConfigurations]
  );

  const handleDeleteChannel = useCallback(
    async (channelId: string) => {
      Modal.confirm({
        title: t('deleteConfig.title'),
        content: t('deleteConfig.content'),
        okText: t('deleteConfig.okText'),
        cancelText: t('cancel', { ns: 'common' }),
        okButtonProps: { danger: true },
        onOk: async () => {
          try {
            const response = await slackApiService.deleteChannelConfig(channelId);
            if (response?.done) {
              trackMixpanelEvent(evt_slack_channel_remove);
            }
            await loadChannelConfigurations();
          } catch (error) {
            logger.error('Failed to delete channel configuration', error);
          }
        },
      });
    },
    [loadChannelConfigurations, trackMixpanelEvent]
  );

  const handleFormSubmit = useCallback(
    (values: ChannelFormValues) => {
      if (editingChannel) {
        handleUpdateChannel(values);
      } else {
        handleAddChannel(values);
      }
    },
    [editingChannel, handleUpdateChannel, handleAddChannel]
  );

  const retryStatusCheck = async () => {
    setIsRetryingStatus(true);
    try {
      await Promise.all([checkSlackConnection(), loadChannelConfigurations()]);
    } finally {
      setIsRetryingStatus(false);
    }
  };

  // Shown whenever the last status check failed, whatever the last known state was.
  const statusErrorAlert =
    hasBusinessAccess && hasStatusError ? (
      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        message={t('connection.statusFailed', {
          defaultValue: 'Could not check the Slack connection.',
        })}
        action={
          <Button size="small" loading={isRetryingStatus} onClick={() => void retryStatusCheck()}>
            {t('connection.retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    ) : null;

  if (isConnected) {
    return (
      <>
        {contextHolder}
        {statusErrorAlert}
        <SlackConnectedCard
          workspace={workspace}
          channels={channels}
          availableChannels={availableChannels}
          onManage={() => setManageModalVisible(true)}
          onDisconnect={handleDisconnect}
        />

        <SlackManageModal
          open={manageModalVisible}
          channels={channels}
          loading={false}
          onClose={() => setManageModalVisible(false)}
          onAddNew={() => setAddModalVisible(true)}
          onEdit={handleOpenEditModal}
          onDelete={handleDeleteChannel}
          onReactivate={handleReactivateChannel}
        />

        <SlackChannelFormModal
          open={addModalVisible}
          form={form}
          editingChannel={editingChannel}
          availableChannels={availableChannels}
          onClose={handleModalClose}
          onSubmit={handleFormSubmit}
          onRefreshChannels={loadAvailableChannels}
        />
      </>
    );
  }

  // The status could not be loaded, so don't claim the workspace is disconnected.
  if (statusErrorAlert) {
    return (
      <>
        {contextHolder}
        {statusErrorAlert}
      </>
    );
  }

  // Disconnected state
  return (
    <>
      {contextHolder}
      <SlackDisconnectedCard
        loading={connecting}
        onConnect={handleConnect}
        hasBusinessAccess={hasBusinessAccess}
      />
    </>
  );
}
