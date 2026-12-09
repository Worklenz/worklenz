import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Flex, Steps, Typography, message } from 'antd';
import { slackApiService, type ISlackChannelConfig } from '@/api/slack/slack.api.service';
import { SlackIcon } from '@/components/settings/integrations/IntegrationIcons';
import {
  SlackIntegration,
  type SlackConnectionState,
} from '@/components/settings/integrations/SlackIntegration';
import { useSlackWorkspaceConnect } from '@/components/settings/integrations/slack/useSlackWorkspaceConnect';
import { SlackProjectChannels } from './SlackProjectChannels';
import { SlackProjectQuickAddModal } from '@/components/projects/integrations/SlackProjectQuickAddModal';
import { useAuthService } from '@/hooks/useAuth';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { canUseFeature } from '@/utils/subscription-utils';
import { showUpgradePrompt } from '@/features/admin-center/admin-center.slice';
import {
  IntegrationDetail,
  useIntegrationCenter,
  useIntegrationSource,
} from '../integration-center-context';
import type { IntegrationCenterEntry, IntegrationSourceProps } from '../integration-center.types';

const SLACK_ID = 'slack';

function useSlackEntryBase(): Pick<
  IntegrationCenterEntry,
  'id' | 'name' | 'description' | 'icon' | 'category' | 'order'
> {
  const { t } = useTranslation('settings/integrations');
  return {
    id: SLACK_ID,
    name: t('slack.title', { defaultValue: 'Slack' }),
    description: t('slack.description', {
      defaultValue:
        'Integrate Slack to receive real-time notifications, create tasks, and sync your team.',
    }),
    icon: <SlackIcon />,
    category: 'messaging',
    order: 10,
  };
}

export function SlackSource({ projectId }: IntegrationSourceProps) {
  return projectId ? <SlackProjectSource projectId={projectId} /> : <SlackTeamSource />;
}

function SlackTeamSource() {
  const { t } = useTranslation('settings/integrations');
  const base = useSlackEntryBase();
  const [state, setState] = useState<SlackConnectionState | null>(null);

  const entry: IntegrationCenterEntry = !state
    ? { ...base, status: 'loading' }
    : !state.hasBusinessAccess
      ? {
          ...base,
          status: 'locked',
          planLabel: t('center.planBusiness', { defaultValue: 'Business' }),
        }
      : state.connected === null
        ? { ...base, status: 'loading' }
        : state.statusFailed
          ? { ...base, status: 'unknown' }
          : state.connected
            ? { ...base, status: 'connected', summary: state.workspaceName }
            : { ...base, status: 'available' };
  useIntegrationSource(SLACK_ID, { entries: [entry] });

  return (
    <IntegrationDetail id={SLACK_ID}>
      <SlackIntegration onStatusChange={setState} />
    </IntegrationDetail>
  );
}

interface SlackProjectStatus {
  channels: ISlackChannelConfig[];
  channelsFailed: boolean;
  workspaceConnected: boolean;
  workspaceFailed: boolean;
  projectId: string;
  /** The refresh this status was loaded for. */
  attempt: number;
}

function SlackProjectSource({ projectId }: { projectId: string }) {
  const { t } = useTranslation('settings/integrations');
  const base = useSlackEntryBase();
  const { close, projectName } = useIntegrationCenter();
  const dispatch = useAppDispatch();
  const authService = useAuthService();
  const hasSlackAccess = canUseFeature(authService.getCurrentSession(), 'slack_integration');
  // Connecting the workspace is limited to owners and admins.
  const canConnectWorkspace = authService.isOwnerOrAdmin();
  // Project channels follow the project settings permission, as on the server.
  const canManageChannels = useProjectPermissions(projectId).permissions.settings;
  const [messageApi, messageContext] = message.useMessage();
  const [status, setStatus] = useState<SlackProjectStatus | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [editingChannel, setEditingChannel] = useState<ISlackChannelConfig | null>(null);
  // After connecting the workspace, continue straight to choosing a channel
  // once the status for that refresh has loaded.
  const [addAfterAttempt, setAddAfterAttempt] = useState<number | null>(null);
  const attemptRef = useRef(attempt);
  attemptRef.current = attempt;
  const { connect, connecting } = useSlackWorkspaceConnect(messageApi, () => {
    const next = attemptRef.current + 1;
    setAddAfterAttempt(next);
    setAttempt(next);
  });

  useEffect(() => {
    if (addAfterAttempt === null || !status || status.attempt < addAfterAttempt) return;
    // If the refresh failed, keep waiting so a manual retry still continues.
    if (status.workspaceFailed) return;
    setAddAfterAttempt(null);
    if (status.workspaceConnected) setIsAddOpen(true);
  }, [addAfterAttempt, status]);

  // A pending continuation belongs to the project it was started from.
  useEffect(() => {
    setAddAfterAttempt(null);
  }, [projectId]);

  useEffect(() => {
    // Slack endpoints are only called for teams whose plan includes Slack.
    if (!hasSlackAccess) return;
    let isCurrent = true;
    // Keep showing the current status while refreshing the same project.
    setStatus(previous => (previous?.projectId === projectId ? previous : null));
    void Promise.allSettled([
      slackApiService.getProjectChannelConfigs(projectId),
      slackApiService.getStatus(),
    ]).then(([configs, workspace]) => {
      if (!isCurrent) return;
      const configsOk = configs.status === 'fulfilled' && Boolean(configs.value?.done);
      setStatus({
        channels: configsOk && configs.status === 'fulfilled' ? configs.value.body || [] : [],
        channelsFailed: !configsOk,
        workspaceConnected: workspace.status === 'fulfilled' && Boolean(workspace.value?.connected),
        workspaceFailed: workspace.status === 'rejected',
        projectId,
        attempt,
      });
    });
    return () => {
      isCurrent = false;
    };
  }, [projectId, hasSlackAccess, attempt]);

  const channels = status?.channels ?? [];
  const activeChannels = channels.filter(channel => channel.isActive);
  const channelSummary = (list: ISlackChannelConfig[]) =>
    list.map(channel => `#${channel.slackChannelName}`).join(', ');
  const entry: IntegrationCenterEntry = !hasSlackAccess
    ? {
        ...base,
        status: 'locked',
        planLabel: t('center.planBusiness', { defaultValue: 'Business' }),
      }
    : !status
      ? { ...base, status: 'loading' }
      : activeChannels.length > 0
        ? { ...base, status: 'connected', summary: channelSummary(activeChannels) }
        : status.channelsFailed || status.workspaceFailed
          ? { ...base, status: 'unknown' }
          : channels.length > 0
            ? {
                ...base,
                status: 'attention',
                statusText: t('center.slackAllChannelsOff', {
                  defaultValue: 'Notifications turned off',
                }),
                summary: channelSummary(channels),
              }
            : status.workspaceConnected
              ? { ...base, status: 'team' }
              : { ...base, status: 'available' };
  useIntegrationSource(SLACK_ID, { entries: [entry] });

  const openUpgrade = () => {
    close();
    dispatch(
      showUpgradePrompt({
        title: base.name,
        description: t('center.slackPlanRequired', {
          defaultValue: 'Slack integration requires a Business plan.',
        }),
      })
    );
  };
  const renderAction = () => {
    if (!hasSlackAccess) {
      return (
        <>
          <Alert
            type="info"
            showIcon
            message={t('center.slackPlanRequired', {
              defaultValue: 'Slack integration requires a Business plan.',
            })}
          />
          <Button type="primary" onClick={openUpgrade}>
            {t('center.viewPlans', { defaultValue: 'View plans' })}
          </Button>
        </>
      );
    }
    if (status && !status.workspaceConnected && !status.workspaceFailed) {
      if (!canConnectWorkspace) {
        return (
          <Alert
            type="info"
            showIcon
            message={t('center.slackWorkspaceAskAdmin', {
              defaultValue: 'Ask a workspace admin to connect the Slack workspace.',
            })}
          />
        );
      }
      return (
        <>
          <Steps
            direction="vertical"
            size="small"
            current={0}
            items={[
              {
                title: t('center.slackStepConnect', {
                  defaultValue: 'Connect your Slack workspace',
                }),
                description: t('center.slackStepConnectHint', {
                  defaultValue:
                    'Opens Slack in a new window. The connection is shared by the team.',
                }),
              },
              {
                title: t('center.slackStepChannel', {
                  defaultValue: 'Choose a channel for this project',
                }),
              },
            ]}
          />
          <Button
            type="primary"
            icon={<SlackIcon />}
            loading={connecting}
            onClick={() => void connect()}
          >
            {t('center.slackConnectWorkspace', { defaultValue: 'Connect Slack workspace' })}
          </Button>
        </>
      );
    }
    if (status?.workspaceConnected && !canManageChannels) {
      return (
        <Alert
          type="info"
          showIcon
          message={t('center.slackAskProjectManager', {
            defaultValue: 'Ask a project manager to add or change this project’s Slack channels.',
          })}
        />
      );
    }
    return (
      <Button
        type="primary"
        loading={!status}
        disabled={!status?.workspaceConnected}
        onClick={() => {
          setEditingChannel(null);
          setIsAddOpen(true);
        }}
      >
        {t('center.addSlackChannel', { defaultValue: 'Add project channel' })}
      </Button>
    );
  };

  return (
    <IntegrationDetail id={SLACK_ID}>
      {messageContext}
      <Flex vertical gap={16} align="flex-start">
        {status && (status.channelsFailed || status.workspaceFailed) && (
          <Alert
            type="warning"
            showIcon
            style={{ alignSelf: 'stretch' }}
            message={t('center.projectStatusError', {
              defaultValue: 'Some project connection statuses could not be loaded.',
            })}
            action={
              <Button size="small" onClick={() => setAttempt(value => value + 1)}>
                {t('center.retry', { defaultValue: 'Retry' })}
              </Button>
            }
          />
        )}
        {channels.length > 0 && (
          <SlackProjectChannels
            channels={channels}
            messageApi={messageApi}
            canManage={canManageChannels}
            onEdit={channel => {
              setEditingChannel(channel);
              setIsAddOpen(true);
            }}
            onChanged={() => setAttempt(value => value + 1)}
          />
        )}
        {status?.workspaceConnected && (
          <Typography.Text type="secondary">
            {t('center.slackTeamScope', {
              defaultValue: 'The Slack workspace connection is shared by the team.',
            })}
          </Typography.Text>
        )}
        {renderAction()}
      </Flex>
      <SlackProjectQuickAddModal
        open={isAddOpen}
        projectId={projectId}
        projectName={projectName}
        editingChannel={editingChannel}
        onClose={() => {
          setIsAddOpen(false);
          setEditingChannel(null);
        }}
        onSuccess={() => setAttempt(value => value + 1)}
      />
    </IntegrationDetail>
  );
}
