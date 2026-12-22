import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Form,
  Modal,
  Select,
  message,
  ReloadOutlined,
  theme,
  Alert,
  Space,
  Typography,
} from '@/shared/antd-imports';
import { slackApiService } from '@/api/slack/slack.api.service';
import type { ISlackChannel, ISlackChannelConfig } from '@/api/slack/slack.api.service';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_slack_channel_add } from '@/shared/worklenz-analytics-events';
import logger from '@/utils/errorLogger';
import { decodeHtmlEntities } from '@/utils/html-entities';

interface SlackProjectQuickAddModalProps {
  open: boolean;
  projectId: string;
  projectName?: string;
  onClose: () => void;
  onSuccess?: () => void;
  /** Edits this channel's notifications instead of adding a channel. */
  editingChannel?: ISlackChannelConfig | null;
}

const NOTIFICATION_TYPE_DEFINITIONS = [
  {
    value: 'task_created',
    labelKey: 'notificationTypes.taskCreated',
    defaultValue: 'Task Created',
  },
  {
    value: 'task_assigned',
    labelKey: 'notificationTypes.taskAssigned',
    defaultValue: 'Task Assigned',
  },
  {
    value: 'status_changed',
    labelKey: 'notificationTypes.statusChanged',
    defaultValue: 'Status Changed',
  },
  {
    value: 'task_completed',
    labelKey: 'notificationTypes.taskCompleted',
    defaultValue: 'Task Completed',
  },
  {
    value: 'comment_added',
    labelKey: 'notificationTypes.commentAdded',
    defaultValue: 'Comment Added',
  },
  {
    value: 'due_date_changed',
    labelKey: 'notificationTypes.dueDateChanged',
    defaultValue: 'Due Date Changed',
  },
];

export const SlackProjectQuickAddModal: React.FC<SlackProjectQuickAddModalProps> = ({
  open,
  projectId,
  projectName,
  onClose,
  onSuccess,
  editingChannel,
}) => {
  const isEditing = Boolean(editingChannel);
  const { t } = useTranslation('project-integrations');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { token } = theme.useToken();
  const [form] = Form.useForm();
  const [messageApi, contextHolder] = message.useMessage();
  const [availableChannels, setAvailableChannels] = useState<ISlackChannel[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const { Text } = Typography;

  // Memoize notification options
  const notificationOptions = useMemo(
    () =>
      NOTIFICATION_TYPE_DEFINITIONS.map(({ value, labelKey, defaultValue }) => ({
        value,
        label: t(labelKey, { defaultValue }),
      })),
    [t]
  );

  // Memoize channel options. Keep the edited channel labelled even if Slack no longer lists it.
  const channelOptions = useMemo(() => {
    const options = availableChannels.map(channel => ({
      value: channel.id,
      label: (
        <span>
          {channel.is_private && '🔒 '} #{channel.channel_name}
        </span>
      ),
    }));
    if (
      editingChannel &&
      !availableChannels.some(channel => channel.id === editingChannel.slackChannelId)
    ) {
      options.unshift({
        value: editingChannel.slackChannelId,
        label: <span>#{editingChannel.slackChannelName}</span>,
      });
    }
    return options;
  }, [availableChannels, editingChannel]);

  const loadAvailableChannels = async () => {
    try {
      const channels = await slackApiService.getAvailableChannels();
      setAvailableChannels(channels);
    } catch (error) {
      console.error('Failed to load available channels:', error);
      messageApi.error(t('errors.loadChannelsFailed', { defaultValue: 'Failed to load channels' }));
    }
  };

  const handleRefreshChannels = async () => {
    try {
      setRefreshing(true);
      await slackApiService.refreshChannels();
      await loadAvailableChannels();
    } catch (error) {
      logger.error('Failed to refresh channels', error);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSubmit = async (values: { slackChannelId: string; notificationTypes: string[] }) => {
    try {
      setSubmitting(true);
      await slackApiService.createChannelConfig({
        projectId,
        slackChannelId: values.slackChannelId,
        notificationTypes: values.notificationTypes,
        autoJoin: false,
        // Editing must not turn a paused channel back on.
        keepActiveState: isEditing,
      });
      if (!isEditing) {
        trackMixpanelEvent(evt_slack_channel_add, {
          project_id: projectId,
          notification_count: values.notificationTypes?.length ?? 0,
        });
      }
      messageApi.success(
        isEditing
          ? t('messages.channelUpdated', { defaultValue: 'Slack channel updated' })
          : t('messages.integrationAdded', {
              defaultValue: 'Slack integration added successfully!',
            })
      );
      form.resetFields();
      onSuccess?.();
      onClose();
    } catch (error) {
      console.error('Failed to add Slack integration:', error);
      messageApi.error(
        t('errors.addIntegrationFailed', { defaultValue: 'Failed to add integration' })
      );
    } finally {
      setSubmitting(false);
    }
  };

  useEffect(() => {
    if (open) {
      loadAvailableChannels();
      form.setFieldsValue(
        editingChannel
          ? {
              slackChannelId: editingChannel.slackChannelId,
              notificationTypes: editingChannel.notificationTypes ?? [],
            }
          : {
              slackChannelId: undefined,
              // Default notification types
              notificationTypes: ['task_created', 'task_assigned', 'status_changed'],
            }
      );
    }
  }, [open, form, editingChannel]);

  return (
    <Modal
      title={
        isEditing
          ? t('slack.editTitle', { defaultValue: 'Edit Slack channel' })
          : t('slack.quickAddTitle', { defaultValue: 'Add Slack to Project' })
      }
      open={open}
      onCancel={onClose}
      footer={null}
      width={500}
      styles={{
        body: { padding: '24px' },
      }}
    >
      {contextHolder}
      <Form form={form} layout="vertical" onFinish={handleSubmit}>
        {projectName && (
          <Alert
            message={
              <Text>
                ℹ️ {t('slack.currentProject', { defaultValue: 'Project' })}:{' '}
                <Text strong>{decodeHtmlEntities(projectName)}</Text>
              </Text>
            }
            type="info"
            style={{ marginBottom: '16px' }}
          />
        )}

        <Form.Item
          name="slackChannelId"
          label={
            <Space style={{ width: '100%', justifyContent: 'space-between' }}>
              <span>{t('slack.selectChannel', { defaultValue: 'Slack Channel' })}</span>
              <Button
                type="link"
                size="small"
                icon={<ReloadOutlined />}
                onClick={handleRefreshChannels}
                loading={refreshing}
                style={{ padding: 0, height: 'auto' }}
              >
                {t('slack.refresh', { defaultValue: 'Refresh' })}
              </Button>
            </Space>
          }
          rules={[
            {
              required: true,
              message: t('validation.selectChannel', {
                defaultValue: 'Please select a Slack channel',
              }),
            },
          ]}
        >
          <Select
            placeholder={t('slack.selectChannelPlaceholder', {
              defaultValue: 'Select a Slack channel...',
            })}
            showSearch
            // The channel identifies the configuration, so editing keeps it.
            disabled={isEditing}
            optionFilterProp="children"
            options={channelOptions}
            filterOption={(input, option) => {
              const channelName =
                availableChannels.find(c => c.id === option?.value)?.channel_name || '';
              return channelName.toLowerCase().includes(input.toLowerCase());
            }}
          />
        </Form.Item>

        <Form.Item
          name="notificationTypes"
          label={t('slack.selectNotifications', { defaultValue: 'Notification Types' })}
          rules={[
            {
              required: true,
              message: t('validation.selectNotifications', {
                defaultValue: 'Please select notification types',
              }),
            },
          ]}
        >
          <Select
            mode="multiple"
            placeholder={t('slack.selectNotificationsPlaceholder', {
              defaultValue: 'Select notification types...',
            })}
            options={notificationOptions}
          />
        </Form.Item>

        <Alert
          message={
            <Text style={{ fontSize: '12px' }}>
              💡{' '}
              {t('slack.inviteBotTip', {
                defaultValue: 'Tip: Make sure to invite @Worklenz bot to your Slack channel first!',
              })}
            </Text>
          }
          type="warning"
          showIcon
          style={{ marginBottom: '16px' }}
        />

        <Form.Item style={{ marginBottom: 0 }}>
          <Space style={{ width: '100%', justifyContent: 'flex-end' }}>
            <Button onClick={onClose}>{t('cancel', { defaultValue: 'Cancel' })}</Button>
            <Button type="primary" htmlType="submit" loading={submitting}>
              {isEditing
                ? t('slack.saveButton', { defaultValue: 'Save' })
                : t('slack.addButton', { defaultValue: 'Add Integration' })}
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </Modal>
  );
};
