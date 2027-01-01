import {
  Timeline,
  Typography,
  Flex,
  ConfigProvider,
  Tag,
  Tooltip,
  Skeleton,
  Button,
  Popover,
} from '@/shared/antd-imports';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRightOutlined } from '@/shared/antd-imports';

import {
  IActivityLog,
  IActivityLogAttributeTypes,
  IActivityLogsResponse,
} from '@/types/tasks/task-activity-logs-get-request';
import SingleAvatar from '@/components/common/single-avatar/single-avatar';
import { taskActivityLogsApiService } from '@/api/tasks/task-activity-logs.api.service';
import { useAppSelector } from '@/hooks/useAppSelector';
import { calculateTimeGap } from '@/utils/calculate-time-gap';
import { formatDateTimeWithLocale } from '@/utils/format-date-time-with-locale';
import logger from '@/utils/errorLogger';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { useAuthService } from '@/hooks/useAuth';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';
import { useAppSumoTracking } from '@/hooks/useAppSumoTracking';
import { AppSumoUpsellEvents } from '@/types/mixpanel-events.types';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { stripHtmlTags } from '@/utils/sanitizeInput';

interface TaskDrawerActivityLogProps {
  refreshTrigger?: number;
  isActive?: boolean;
}

const TaskDrawerActivityLog = ({ refreshTrigger = 0, isActive = true }: TaskDrawerActivityLogProps) => {
  const dispatch = useAppDispatch();
  const [activityLogs, setActivityLogs] = useState<IActivityLogsResponse>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [isHistoryPopoverOpen, setIsHistoryPopoverOpen] = useState(false);
  const { selectedTaskId, taskFormViewModel, lastDeletedTaskId } = useAppSelector(state => state.taskDrawerReducer);
  const { mode: themeMode } = useAppSelector(state => state.themeReducer);
  const { socket } = useSocket();
  const selectedTaskIdRef = useRef(selectedTaskId);
  selectedTaskIdRef.current = selectedTaskId;
  const lastDeletedTaskIdRef = useRef(lastDeletedTaskId);
  lastDeletedTaskIdRef.current = lastDeletedTaskId;
  const hasLoadedRef = useRef(false);
  // Monotonic request id so an older overlapping refresh cannot overwrite a newer one.
  const activityLogRequestIdRef = useRef(0);
  const { t, i18n } = useTranslation('task-drawer/task-drawer');
  const currentSession = useAuthService().getCurrentSession();
  const hasBusinessAccess = hasBusinessFeatureAccess(currentSession);
  const { trackAppSumoEvent } = useAppSumoTracking();
  const isAppSumoUser = String(currentSession?.subscription_type || '').toLowerCase().includes('appsumo');

  const fetchActivityLogs = useCallback(async (options?: { silent?: boolean }) => {
    if (!selectedTaskId || selectedTaskId === lastDeletedTaskId) return;
    const requestedTaskId = selectedTaskId;
    const requestId = ++activityLogRequestIdRef.current;
    const silent = options?.silent && hasLoadedRef.current;
    if (!silent) setLoading(true);
    try {
      const res = await taskActivityLogsApiService.getActivityLogsByTaskId(requestedTaskId);
      if (
        requestId !== activityLogRequestIdRef.current ||
        selectedTaskIdRef.current !== requestedTaskId ||
        lastDeletedTaskIdRef.current === requestedTaskId
      ) {
        return;
      }
      if (res.done) {
        setActivityLogs(res.body);
        hasLoadedRef.current = true;
      }
    } catch (error) {
      logger.error('Error fetching activity logs', error);
    } finally {
      if (
        requestId === activityLogRequestIdRef.current &&
        selectedTaskIdRef.current === requestedTaskId &&
        !silent
      ) {
        setLoading(false);
      }
    }
  }, [selectedTaskId, lastDeletedTaskId]);

  useEffect(() => {
    hasLoadedRef.current = false;
    fetchActivityLogs();
  }, [selectedTaskId, taskFormViewModel, fetchActivityLogs]);

  // Local time-log create/edit/delete bumps this from the drawer parent.
  useEffect(() => {
    if (refreshTrigger > 0) {
      void fetchActivityLogs({ silent: true });
    }
  }, [refreshTrigger, fetchActivityLogs]);

  // Catch updates that landed while this tab was hidden.
  useEffect(() => {
    if (isActive) {
      void fetchActivityLogs({ silent: true });
    }
  }, [isActive, fetchActivityLogs]);

  useEffect(() => {
    if (!socket || !selectedTaskId) return;

    const matchesSelectedTask = (taskId?: string | null) =>
      !!taskId && taskId === selectedTaskIdRef.current;

    const handleTimeLogUpdated = (data: { task_id?: string } | null) => {
      if (matchesSelectedTask(data?.task_id)) {
        void fetchActivityLogs({ silent: true });
      }
    };

    const handleTimerStop = (data: unknown) => {
      try {
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        const payload = parsed as {
          task_id?: string;
          id?: string;
          discarded?: boolean;
          over_limit?: boolean;
        } | null;
        if (!payload || payload.discarded || payload.over_limit) return;
        const taskId = payload.task_id || payload.id;
        if (matchesSelectedTask(taskId)) {
          void fetchActivityLogs({ silent: true });
        }
      } catch (error) {
        logger.error('Error handling timer stop for activity log', error);
      }
    };

    const handleCommentsUpdated = (data: string | { task_id?: string }) => {
      const taskId = typeof data === 'string' ? data : data?.task_id;
      if (matchesSelectedTask(taskId)) {
        void fetchActivityLogs({ silent: true });
      }
    };

    socket.on(SocketEvents.TASK_TIME_LOG_UPDATED.toString(), handleTimeLogUpdated);
    socket.on(SocketEvents.TASK_TIMER_STOP.toString(), handleTimerStop);
    socket.on(SocketEvents.TASK_COMMENTS_UPDATED.toString(), handleCommentsUpdated);

    return () => {
      socket.off(SocketEvents.TASK_TIME_LOG_UPDATED.toString(), handleTimeLogUpdated);
      socket.off(SocketEvents.TASK_TIMER_STOP.toString(), handleTimerStop);
      socket.off(SocketEvents.TASK_COMMENTS_UPDATED.toString(), handleCommentsUpdated);
    };
  }, [socket, selectedTaskId, fetchActivityLogs]);

  const renderAttributeType = (activity: IActivityLog) => {
    // Strip tags via DOMPurify + textContent — never assign untrusted input to
    // `innerHTML` (stored XSS when comment activity values contain markup).
    const truncateText = (text?: string) => {
      if (!text) return text;
      const plainText = stripHtmlTags(text);
      return plainText.length > 28 ? `${plainText.slice(0, 27)}...` : plainText;
    };

    // API replaces underscores with spaces (e.g. time_log → "time log").
    switch (activity.attribute_type?.toLowerCase().replace(/[\s_]+/g, '_')) {
      case IActivityLogAttributeTypes.ASSIGNEES:
        return (
          <Flex gap={4} align="center">
            <SingleAvatar
              avatarUrl={activity.assigned_user?.avatar_url}
              name={activity.assigned_user?.name}
            />
            <Typography.Text>{truncateText(activity.assigned_user?.name)}</Typography.Text>
            <ArrowRightOutlined />
            &nbsp;
            <Tag color={'default'}>
              {activity.log_type === 'create' || activity.log_type === 'assign'
                ? t('taskActivityLogTab.add', { defaultValue: 'ADD' })
                : t('taskActivityLogTab.remove', { defaultValue: 'REMOVE' })}
            </Tag>
          </Flex>
        );

      case IActivityLogAttributeTypes.LABEL:
        return (
          <Flex gap={4} align="center">
            <Tag color={activity.label_data?.color_code}>
              {truncateText(activity.label_data?.name)}
            </Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag color={'default'}>
              {activity.log_type === 'create'
                ? t('taskActivityLogTab.add')
                : t('taskActivityLogTab.remove')}
            </Tag>
          </Flex>
        );

      case IActivityLogAttributeTypes.STATUS:
        return (
          <Flex gap={4} align="center">
            <Tag
              color={
                themeMode === 'dark'
                  ? activity.previous_status?.color_code_dark
                  : activity.previous_status?.color_code
              }
            >
              {truncateText(activity.previous_status?.name) || t('taskActivityLogTab.none')}
            </Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag
              color={
                themeMode === 'dark'
                  ? activity.next_status?.color_code_dark
                  : activity.next_status?.color_code
              }
            >
              {truncateText(activity.next_status?.name) || t('taskActivityLogTab.none')}
            </Tag>
            {activity.source && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {activity.source}
              </Typography.Text>
            )}
          </Flex>
        );

      case IActivityLogAttributeTypes.PRIORITY:
        return (
          <Flex gap={4} align="center">
            <Tag
              color={
                themeMode === 'dark'
                  ? activity.previous_priority?.color_code_dark
                  : activity.previous_priority?.color_code
              }
            >
              {truncateText(activity.previous_priority?.name) || t('taskActivityLogTab.none')}
            </Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag
              color={
                themeMode === 'dark'
                  ? activity.next_priority?.color_code_dark
                  : activity.next_priority?.color_code
              }
            >
              {truncateText(activity.next_priority?.name) || t('taskActivityLogTab.none')}
            </Tag>
          </Flex>
        );

      case IActivityLogAttributeTypes.PHASE:
        return (
          <Flex gap={4} align="center">
            <Tag color={activity.previous_phase?.color_code}>
              {truncateText(activity.previous_phase?.name) || t('taskActivityLogTab.none')}
            </Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag color={activity.next_phase?.color_code}>
              {truncateText(activity.next_phase?.name) || t('taskActivityLogTab.none')}
            </Tag>
          </Flex>
        );

      case IActivityLogAttributeTypes.PROJECT:
        return (
          <Flex gap={4} align="center">
            <Tooltip title={activity.previous || t('taskActivityLogTab.none', { defaultValue: 'None' })}>
              <Tag color={'default'} tabIndex={0}>{truncateText(activity.previous) || t('taskActivityLogTab.none', { defaultValue: 'None' })}</Tag>
            </Tooltip>
            <ArrowRightOutlined />
            &nbsp;
            <Tooltip title={activity.current || t('taskActivityLogTab.none', { defaultValue: 'None' })}>
              <Tag color={'default'} tabIndex={0}>{truncateText(activity.current) || t('taskActivityLogTab.none', { defaultValue: 'None' })}</Tag>
            </Tooltip>
          </Flex>
        );

      case IActivityLogAttributeTypes.PROGRESS:
        return (
          <Flex gap={4} align="center">
            <Tag color="blue">{activity.previous || '0'}%</Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag color="blue">{activity.current || '0'}%</Tag>
          </Flex>
        );

      case IActivityLogAttributeTypes.WEIGHT:
        return (
          <Flex gap={4} align="center">
            <Tag color="purple">
              {t('taskActivityLogTab.weight')}: {activity.previous || '100'}
            </Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag color="purple">
              {t('taskActivityLogTab.weight')}: {activity.current || '100'}
            </Tag>
          </Flex>
        );

      case IActivityLogAttributeTypes.TIME_LOG: {
        const isMove = activity.source === 'moved_to' || activity.source === 'moved_from';
        const previousLabel =
          isMove && activity.source === 'moved_from'
            ? activity.previous
              ? t('taskActivityLogTab.movedFrom', {
                  defaultValue: 'From {{location}}',
                  location: activity.previous,
                })
              : t('taskActivityLogTab.movedFromRestricted', {
                  defaultValue: 'From another project',
                })
            : activity.previous;
        const currentLabel =
          isMove && activity.source === 'moved_to'
            ? activity.current
              ? t('taskActivityLogTab.movedTo', {
                  defaultValue: 'To {{location}}',
                  location: activity.current,
                })
              : t('taskActivityLogTab.movedToRestricted', {
                  defaultValue: 'To another project',
                })
            : activity.current;

        return (
          <Flex gap={4} align="center" wrap="wrap">
            <Tooltip title={previousLabel || t('taskActivityLogTab.none', { defaultValue: 'None' })}>
              <Tag color={isMove ? 'orange' : 'default'} tabIndex={0}>
                {truncateText(previousLabel || undefined) || t('taskActivityLogTab.none')}
              </Tag>
            </Tooltip>
            <ArrowRightOutlined />
            &nbsp;
            <Tooltip title={currentLabel || t('taskActivityLogTab.none', { defaultValue: 'None' })}>
              <Tag color={isMove ? 'orange' : 'default'} tabIndex={0}>
                {truncateText(currentLabel || undefined) || t('taskActivityLogTab.none')}
              </Tag>
            </Tooltip>
          </Flex>
        );
      }

      default:
        return (
          <Flex gap={4} align="center">
            <Tag color={'default'}>
              {truncateText(activity.previous) || t('taskActivityLogTab.none')}
            </Tag>
            <ArrowRightOutlined />
            &nbsp;
            <Tag color={'default'}>
              {truncateText(activity.current) || t('taskActivityLogTab.none')}
            </Tag>
          </Flex>
        );
    }
  };

  const getLocalizedAttribute = (rawAttribute?: string): string => {
    if (!rawAttribute) return '';
    const normalized = rawAttribute.toLowerCase().replace(/[\s_]+/g, '_');
    switch (normalized) {
      case 'status':
        return t('taskActivityLogTab.attributes.status', { defaultValue: 'status' });
      case 'priority':
        return t('taskActivityLogTab.attributes.priority', { defaultValue: 'priority' });
      case 'phase':
        return t('taskActivityLogTab.attributes.phase', { defaultValue: 'phase' });
      case 'progress':
        return t('taskActivityLogTab.attributes.progress', { defaultValue: 'progress' });
      case 'weight':
        return t('taskActivityLogTab.attributes.weight', { defaultValue: 'weight' });
      case 'name':
        return t('taskActivityLogTab.attributes.name', { defaultValue: 'name' });
      case 'start_date':
        return t('taskActivityLogTab.attributes.startDate', { defaultValue: 'start date' });
      case 'end_date':
        return t('taskActivityLogTab.attributes.endDate', { defaultValue: 'due date' });
      case 'estimation':
        return t('taskActivityLogTab.attributes.estimation', { defaultValue: 'time estimation' });
      case 'label':
        return t('taskActivityLogTab.attributes.label', { defaultValue: 'label' });
      case 'description':
        return t('taskActivityLogTab.attributes.description', { defaultValue: 'description' });
      case 'attachment':
        return t('taskActivityLogTab.attributes.attachment', { defaultValue: 'attachment' });
      case 'comment':
        return t('taskActivityLogTab.attributes.comment', { defaultValue: 'comment' });
      case 'time_log':
        return t('taskActivityLogTab.attributes.timeLog', { defaultValue: 'time log' });
      case 'assignee':
        return t('taskActivityLogTab.attributes.assignee', { defaultValue: 'assignee' });
      case 'project':
        return t('taskActivityLogTab.attributes.project', { defaultValue: 'project' });
      case 'archive':
        return t('taskActivityLogTab.attributes.archive', { defaultValue: 'archive' });
      default:
        return rawAttribute;
    }
  };

  const renderActivityAction = (activity: IActivityLog) => {
    const attribute = getLocalizedAttribute(activity.attribute_type);
    const logType = activity.log_type?.toLowerCase();
    const normalizedAttribute = activity.attribute_type?.toLowerCase().replace(/[\s_]+/g, '_');
    const isTimeLogMove =
      normalizedAttribute === 'time_log' &&
      (activity.source === 'moved_to' || activity.source === 'moved_from');

    let prefix = activity.log_text || '';
    if (isTimeLogMove) {
      prefix = t('taskActivityLogTab.movedThe', { defaultValue: 'moved the ' });
    } else if (logType === 'update') {
      prefix = t('taskActivityLogTab.updatedThe', { defaultValue: 'updated the ' });
    } else if (logType === 'create' || logType === 'assign') {
      prefix = t('taskActivityLogTab.addedA', { defaultValue: 'added ' });
    } else if (logType === 'delete' || logType === 'unassign') {
      prefix = t('taskActivityLogTab.removedA', { defaultValue: 'removed ' });
    }

    const suffix = t('taskActivityLogTab.periodSuffix', { defaultValue: '.' });

    return (
      <>
        <Typography.Text>{prefix}</Typography.Text>
        <Typography.Text strong>{attribute}</Typography.Text>
        <Typography.Text>{suffix}</Typography.Text>
      </>
    );
  };

  const ninetyDaysAgo = Date.now() - 90 * 24 * 60 * 60 * 1000;
  const allLogs = activityLogs.logs || [];
  const visibleLogs = hasBusinessAccess
    ? allLogs
    : allLogs.filter(log => {
        if (!log.created_at) return true;
        return new Date(log.created_at).getTime() >= ninetyDaysAgo;
      });
  const lockedCount = hasBusinessAccess ? 0 : allLogs.length - visibleLogs.length;

  return (
    <ConfigProvider
      theme={{
        components: {
          Timeline: { itemPaddingBottom: 20 },
        },
      }}
    >
      <Skeleton active loading={loading}>
        <Timeline className="wl-activity" style={{ marginBlockStart: 16 }}>
          {visibleLogs.map((activity, index) => (
            <Timeline.Item
              key={index}
              dot={
                <SingleAvatar
                  avatarUrl={activity.done_by?.avatar_url}
                  name={activity.done_by?.name}
                  size={24}
                  fontSize={11}
                  marginRight={0}
                />
              }
            >
                <Flex vertical gap={6}>
                  <Flex gap={4} align="center" wrap="wrap">
                    <Typography.Text strong>{activity.done_by?.name}</Typography.Text>
                    {renderActivityAction(activity)}
                    <Tooltip
                      title={
                        activity.created_at
                          ? formatDateTimeWithLocale(activity.created_at, i18n.language)
                          : ''
                      }
                    >
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {activity.created_at
                          ? calculateTimeGap(activity.created_at, i18n.language)
                          : ''}
                      </Typography.Text>
                    </Tooltip>
                  </Flex>
                  {renderAttributeType(activity)}
                </Flex>
            </Timeline.Item>
          ))}
          <Timeline.Item
            dot={
              <SingleAvatar
                avatarUrl={activityLogs.avatar_url}
                name={activityLogs.name}
                size={24}
                fontSize={11}
                marginRight={0}
              />
            }
          >
                <Flex gap={4} align="center" wrap="wrap">
                  <Typography.Text strong>{activityLogs.name}</Typography.Text>
                  <Typography.Text>
                    {t('taskActivityLogTab.createdTask', { defaultValue: 'created the task.' })}
                  </Typography.Text>
                  <Tooltip
                    title={
                      activityLogs.created_at
                        ? formatDateTimeWithLocale(activityLogs.created_at, i18n.language)
                        : ''
                    }
                  >
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {activityLogs.created_at
                        ? calculateTimeGap(activityLogs.created_at, i18n.language)
                        : ''}
                    </Typography.Text>
                  </Tooltip>
                </Flex>
          </Timeline.Item>
        </Timeline>
        {lockedCount > 0 && (
          <Flex gap={8} style={{ marginTop: 8, marginBottom: 8 }} align="center" justify="space-between">
            <Typography.Text type="secondary">
              {t('taskActivityLogTab.historyLockedBoundary', {
                defaultValue: 'Activity history is limited to the last 90 days on this plan',
              })}
            </Typography.Text>
            <Popover
              trigger="click"
              open={isHistoryPopoverOpen}
              onOpenChange={open => {
                setIsHistoryPopoverOpen(open);
                if (isAppSumoUser) {
                  trackAppSumoEvent(
                    open ? AppSumoUpsellEvents.UPGRADE_PROMPT_SHOWN : AppSumoUpsellEvents.UPGRADE_PROMPT_DISMISSED,
                    { feature: 'task_activity_history' }
                  );
                }
              }}
              title={t('taskActivityLogTab.historyLockedTitle', {
                defaultValue: 'Activity History Locked',
              })}
              content={
                <Flex vertical gap={12} style={{ maxWidth: 280 }}>
                  <Typography.Text>
                    {t('taskActivityLogTab.historyLockedBody', {
                      defaultValue:
                        'Task activity beyond 90 days is available on the Business plan.',
                    })}
                  </Typography.Text>
                  <Button
                    type="primary"
                    onClick={() => {
                      setIsHistoryPopoverOpen(false);
                      if (isAppSumoUser) {
                        trackAppSumoEvent(AppSumoUpsellEvents.LOCKED_HISTORY_VIEW_CLICKED, { feature: 'task_activity_history' });
                        trackAppSumoEvent(AppSumoUpsellEvents.UPGRADE_NOW_CLICKED, { feature: 'task_activity_history' });
                      }
                      dispatch(toggleUpgradeModal('task_drawer_activity_log'));
                    }}
                  >
                    {t('upgradeNow', { defaultValue: 'Upgrade Now' })}
                  </Button>
                </Flex>
              }
            >
              <Button size="small">
                {t('taskActivityLogTab.viewFullActivity', {
                  defaultValue: 'View activity history',
                })}
              </Button>
            </Popover>
          </Flex>
        )}
      </Skeleton>
    </ConfigProvider>
  );
};

export default TaskDrawerActivityLog;
