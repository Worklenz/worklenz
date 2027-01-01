import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Popconfirm, Typography, theme } from 'antd';
import { Tag } from '@/shared/ui/tag';
import type { MessageInstance } from 'antd/es/message/interface';
import { slackApiService, type ISlackChannelConfig } from '@/api/slack/slack.api.service';
import logger from '@/utils/errorLogger';

interface SlackProjectChannelsProps {
  channels: ISlackChannelConfig[];
  messageApi: MessageInstance;
  onEdit: (channel: ISlackChannelConfig) => void;
  /** False hides the actions for people without project settings access. */
  canManage?: boolean;
  /** Called after a channel was turned on or off. */
  onChanged: () => void;
}

/** The project's Slack channels, with editing, test messages and on/off. */
export function SlackProjectChannels({
  channels,
  messageApi,
  onEdit,
  onChanged,
  canManage = true,
}: SlackProjectChannelsProps) {
  const { t } = useTranslation('settings/integrations');
  const { token } = theme.useToken();
  const [busy, setBusy] = useState<{ id: string; action: 'test' | 'toggle' } | null>(null);

  const sendTest = async (channel: ISlackChannelConfig) => {
    setBusy({ id: channel.id, action: 'test' });
    try {
      const response = await slackApiService.sendTestNotification(channel.id);
      if (response?.done === false) throw new Error(response.message);
      messageApi.success(
        t('center.slackTestSent', {
          defaultValue: 'Test message sent to #{{channel}}',
          channel: channel.slackChannelName,
        })
      );
    } catch (error) {
      logger.error('Failed to send Slack test message', error);
      messageApi.error(
        t('center.slackTestFailed', {
          defaultValue:
            'Could not send a test message. Check that the Worklenz bot is in the channel.',
        })
      );
    } finally {
      setBusy(null);
    }
  };

  const setActive = async (channel: ISlackChannelConfig, isActive: boolean) => {
    setBusy({ id: channel.id, action: 'toggle' });
    try {
      await slackApiService.updateChannelConfig(channel.id, { isActive });
      messageApi.success(
        isActive
          ? t('center.slackChannelResumed', { defaultValue: 'Notifications turned on' })
          : t('center.slackChannelPaused', { defaultValue: 'Notifications turned off' })
      );
      onChanged();
    } catch (error) {
      logger.error('Failed to update Slack channel', error);
      messageApi.error(
        t('center.slackChannelUpdateFailed', { defaultValue: 'Could not update the channel.' })
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ alignSelf: 'stretch' }}>
      <Typography.Text strong>
        {t('center.projectChannels', { defaultValue: 'Project channels' })}
      </Typography.Text>
      <ul className="mb-0 mt-2 flex list-none flex-col gap-2 p-0">
        {channels.map(channel => {
          const isBusy = (action: 'test' | 'toggle') =>
            busy?.id === channel.id && busy.action === action;
          return (
            <li
              key={channel.id}
              aria-label={`#${channel.slackChannelName}`}
              style={{
                padding: '10px 12px',
                border: `1px solid ${token.colorBorderSecondary}`,
                borderRadius: token.borderRadius,
              }}
            >
              <Flex justify="space-between" align="center" gap={8} wrap>
                <div className="min-w-0">
                  <Flex align="center" gap={8}>
                    <Typography.Text strong>#{channel.slackChannelName}</Typography.Text>
                    {channel.isActive ? (
                      <Tag color="success" style={{ marginInlineEnd: 0 }}>
                        {t('center.slackChannelOn', { defaultValue: 'On' })}
                      </Tag>
                    ) : (
                      <Tag style={{ marginInlineEnd: 0 }}>
                        {t('center.slackChannelOff', { defaultValue: 'Off' })}
                      </Tag>
                    )}
                  </Flex>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t('center.notificationCount', {
                      defaultValue: '{{count}} notification types',
                      count: channel.notificationTypes?.length ?? 0,
                    })}
                  </Typography.Text>
                </div>
                {canManage && (
                  <Flex gap={4} wrap>
                    {channel.isActive ? (
                      <>
                        <Button size="small" onClick={() => onEdit(channel)}>
                          {t('center.slackEditChannel', { defaultValue: 'Edit' })}
                        </Button>
                        <Button
                          size="small"
                          loading={isBusy('test')}
                          onClick={() => void sendTest(channel)}
                        >
                          {t('center.slackSendTest', { defaultValue: 'Send test' })}
                        </Button>
                        <Popconfirm
                          title={t('center.slackTurnOffConfirm', {
                            defaultValue: 'Stop sending this project’s updates to #{{channel}}?',
                            channel: channel.slackChannelName,
                          })}
                          okText={t('center.slackTurnOff', { defaultValue: 'Turn off' })}
                          onConfirm={() => setActive(channel, false)}
                        >
                          <Button size="small" type="text" danger loading={isBusy('toggle')}>
                            {t('center.slackTurnOff', { defaultValue: 'Turn off' })}
                          </Button>
                        </Popconfirm>
                      </>
                    ) : (
                      <Button
                        size="small"
                        loading={isBusy('toggle')}
                        onClick={() => void setActive(channel, true)}
                      >
                        {t('center.slackTurnOn', { defaultValue: 'Turn on' })}
                      </Button>
                    )}
                  </Flex>
                )}
              </Flex>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
