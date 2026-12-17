import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Modal,
  Radio,
  Select,
  Spin,
  Tag,
  Typography,
  message,
} from '@/shared/antd-imports';
import {
  AffectedTask,
  ResolutionAction,
  TimeOffEntry,
  useApproveTimeOffMutation,
  useFetchTimeOffAffectedTasksQuery,
  useResolveTimeOffMutation,
} from '@/api/schedule/scheduleApi';
import { NOTE_MAX } from './RejectTimeOffModal';
import {
  Choices,
  WarningKind,
  chooseAction,
  disabledReason,
  initialChoices,
  isComplete,
  keepEverything,
  toResolutions,
  warningKinds,
} from './resolutionPlan';

interface Props {
  /** The leave to resolve. Null keeps the popup closed. */
  entry: Pick<TimeOffEntry, 'id' | 'member_name'> | null;
  /** approve: decides a pending request. resolve: changes the tasks of leave that is already approved. */
  mode: 'approve' | 'resolve';
  onClose: () => void;
}

const hours = (value: number) => `${Number(value.toFixed(2))}h`;

const ResolveTasksDrawer: React.FC<Props> = ({ entry, mode, onClose }) => {
  const { t } = useTranslation('home');
  const { data, isFetching, isError, refetch } = useFetchTimeOffAffectedTasksQuery(entry?.id ?? '', {
    skip: !entry,
    refetchOnMountOrArgChange: true,
  });
  const [approveTimeOff, { isLoading: approving }] = useApproveTimeOffMutation();
  const [resolveTimeOff, { isLoading: resolving }] = useResolveTimeOffMutation();

  const [choices, setChoices] = useState<Choices>({});
  const [note, setNote] = useState('');

  const tasks = useMemo(() => data?.body?.tasks ?? [], [data]);
  const leave = data?.body?.leave;

  // A fresh read starts from the server's suggestion again.
  useEffect(() => {
    setChoices(initialChoices(tasks, mode));
  }, [tasks, mode]);
  useEffect(() => {
    if (entry) setNote('');
  }, [entry]);

  const busy = approving || resolving;
  const decidable = tasks.filter(task => !task.locked);

  const submit = async (picked: Choices) => {
    if (!entry || !leave) return;
    const resolutions = toResolutions(tasks, picked);
    try {
      if (mode === 'approve') {
        const result = await approveTimeOff({ id: entry.id, revision: leave.revision, note: note.trim() || undefined, resolutions }).unwrap();
        message.success(t('myTeam.timeOff.approved', { defaultValue: 'Time off approved' }));
        result.body?.warnings?.forEach(warning => message.warning(warning));
      } else {
        const result = await resolveTimeOff({ id: entry.id, revision: leave.revision, resolutions }).unwrap();
        message.success(t('myTeam.timeOff.resolved', { defaultValue: 'Tasks resolved' }));
        result.body?.warnings?.forEach(warning => message.warning(warning));
      }
      onClose();
    } catch (error) {
      const failure = error as { status?: number; data?: { message?: string } };
      if (failure?.status === 409) {
        // Free time or the task list changed since the approver looked: show fresh numbers.
        message.warning(
          failure.data?.message ||
            t('myTeam.timeOff.availabilityChanged', {
              defaultValue: 'Availability changed. The options were refreshed; please check them again.',
            })
        );
        void refetch();
        return;
      }
      message.error(
        failure?.data?.message ||
          t('myTeam.timeOff.resolveError', { defaultValue: 'Could not save your choices' })
      );
    }
  };

  const warningText: Record<WarningKind, string> = {
    becomes_unassigned: t('myTeam.timeOff.warnUnassigned', {
      defaultValue: 'Nobody will be assigned to this task.',
    }),
    over_capacity: t('myTeam.timeOff.warnOverCapacity', {
      defaultValue: 'They will be over capacity on some days.',
    }),
    not_enough_time: t('myTeam.timeOff.warnNotEnough', {
      defaultValue: 'This member does not have enough free time.',
    }),
    keeps_conflict: t('myTeam.timeOff.warnKeep', {
      defaultValue: 'The task stays on the leave days (conflict).',
    }),
  };

  const actionLabel: Record<ResolutionAction, string> = {
    cover_by_coassignee: t('myTeam.timeOff.actionCover', { defaultValue: 'Cover by co-assignee' }),
    redistribute: t('myTeam.timeOff.actionRedistribute', { defaultValue: 'Redistribute over their other days' }),
    reassign: t('myTeam.timeOff.actionReassign', { defaultValue: 'Reassign' }),
    unassign: t('myTeam.timeOff.actionUnassign', { defaultValue: 'Unassign' }),
    keep: t('myTeam.timeOff.actionKeep', { defaultValue: 'Keep (conflict)' }),
  };

  const renderDetail = (task: AffectedTask, action: ResolutionAction) => {
    if (action === 'cover_by_coassignee' && !disabledReason(task, action)) {
      return (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {task.days
            .map(day =>
              `${day.date}: ${day.co_assignees.map(co => `${co.name} ${hours(co.free_hours)} ${t('myTeam.timeOff.free', { defaultValue: 'free' })}`).join(', ')}`
            )
            .join(' · ')}
        </Typography.Text>
      );
    }
    if (action === 'redistribute' && task.redistribute?.available) {
      return (
        <Flex vertical gap={2}>
          {task.redistribute.per_day.map(day => (
            <Typography.Text
              key={day.date}
              type={day.over ? 'danger' : 'secondary'}
              style={{ fontSize: 12 }}
            >
              {day.date}: {hours(day.current_hours)} → {hours(day.resulting_hours)} / {hours(day.capacity)}
              {day.over ? ' ⚠' : ''}
            </Typography.Text>
          ))}
        </Flex>
      );
    }
    return null;
  };

  const renderTask = (task: AffectedTask) => {
    const choice = choices[task.task_id];
    const warnings = warningKinds(task, choice);
    const actions: ResolutionAction[] = ['cover_by_coassignee', 'redistribute', 'reassign', 'unassign', 'keep'];

    return (
      <Card
        key={task.task_id}
        size="small"
        title={
          <Flex align="center" gap={8} wrap="wrap">
            <Typography.Text strong>
              {task.parent_task_name ? `↳ ${task.name}` : task.name}
            </Typography.Text>
            {task.project_name && <Tag color={task.project_color || undefined}>{task.project_name}</Tag>}
            {task.is_recurring && <Tag>{t('myTeam.timeOff.recurring', { defaultValue: 'Recurring' })}</Tag>}
            {task.has_logged_time && <Tag color="blue">{t('myTeam.timeOff.hasLoggedTime', { defaultValue: 'Has logged time' })}</Tag>}
          </Flex>
        }
        extra={<Typography.Text>{hours(task.total_needed_hours)}</Typography.Text>}
      >
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
          {task.start_date ?? task.end_date}
          {task.end_date && task.end_date !== task.start_date ? ` – ${task.end_date}` : ''}
          {task.parent_task_name ? ` · ${task.parent_task_name}` : ''}
        </Typography.Paragraph>

        {task.locked ? (
          <Alert
            type="info"
            showIcon
            message={t('myTeam.timeOff.alreadyResolved', {
              defaultValue: 'Already {{action}} for this time off.',
              action: actionLabel[task.existing_resolution?.action ?? 'reassign'].toLowerCase(),
            })}
          />
        ) : (
          <Radio.Group
            value={choice?.action}
            onChange={event => setChoices(current => chooseAction(task, current, event.target.value))}
            style={{ width: '100%' }}
          >
            <Flex vertical gap={8}>
              {actions.map(action => {
                const reason = disabledReason(task, action);
                return (
                  <div key={action}>
                    <Radio value={action} disabled={!!reason} aria-label={`${actionLabel[action]} ${task.name}`}>
                      {actionLabel[action]}
                    </Radio>
                    {reason && (
                      <Typography.Text type="secondary" style={{ fontSize: 12, marginInlineStart: 8 }}>
                        {reason}
                      </Typography.Text>
                    )}
                    {choice?.action === action && !reason && (
                      <div style={{ marginInlineStart: 24, marginTop: 4 }}>
                        {action === 'reassign' ? (
                          <Select
                            style={{ minWidth: 260 }}
                            value={choice.toMemberId}
                            onChange={value =>
                              setChoices(current => ({ ...current, [task.task_id]: { action: 'reassign', toMemberId: value } }))
                            }
                            aria-label={`${t('myTeam.timeOff.freeMembers', { defaultValue: 'Free members' })} ${task.name}`}
                            options={task.free_members.map(member => ({
                              value: member.member_id,
                              label: (
                                <Flex gap={8} align="center">
                                  <span>{member.name}</span>
                                  <Typography.Text type="secondary">
                                    {hours(member.min_free_hours)} {t('myTeam.timeOff.free', { defaultValue: 'free' })}
                                  </Typography.Text>
                                  {!member.enough && (
                                    <Tag color="orange">
                                      {t('myTeam.timeOff.notEnoughTime', { defaultValue: 'Not enough time' })}
                                    </Tag>
                                  )}
                                </Flex>
                              ),
                            }))}
                          />
                        ) : (
                          renderDetail(task, action)
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </Flex>
          </Radio.Group>
        )}

        {warnings.map(kind => (
          <Alert key={kind} type="warning" showIcon style={{ marginTop: 8 }} message={warningText[kind]} />
        ))}
      </Card>
    );
  };

  const complete = isComplete(tasks, choices);

  return (
    <Modal
      open={!!entry}
      onCancel={onClose}
      width="min(720px, 92vw)"
      styles={{ body: { maxHeight: '65vh', overflowY: 'auto', paddingInlineEnd: 4 } }}
      destroyOnHidden
      title={t('myTeam.timeOff.resolveTitle', {
        name: leave?.member?.name ?? entry?.member_name ?? '',
        defaultValue: 'Resolve tasks for {{name}}',
      })}
      footer={
        <Flex justify="space-between" gap={8} wrap="wrap">
          {mode === 'approve' ? (
            <Button disabled={busy || isFetching || isError} onClick={() => void submit(keepEverything(tasks))}>
              {t('myTeam.timeOff.approveNoChanges', { defaultValue: 'Approve with no task changes' })}
            </Button>
          ) : (
            <span />
          )}
          <Flex gap={8}>
            <Button onClick={onClose}>{t('myTeam.timeOff.back', { defaultValue: 'Back' })}</Button>
            <Button
              type="primary"
              loading={busy}
              disabled={isFetching || isError || !complete}
              onClick={() => void submit(choices)}
            >
              {mode === 'approve'
                ? t('myTeam.timeOff.confirmApproval', { defaultValue: 'Confirm approval' })
                : t('myTeam.timeOff.confirmResolve', { defaultValue: 'Save choices' })}
            </Button>
          </Flex>
        </Flex>
      }
    >
      {isFetching && !data ? (
        <Flex justify="center" style={{ padding: 32 }}>
          <Spin />
        </Flex>
      ) : isError ? (
        <Alert
          type="error"
          showIcon
          message={t('myTeam.timeOff.affectedError', { defaultValue: 'Could not load the affected tasks.' })}
          action={
            <Button size="small" onClick={() => void refetch()}>
              {t('myTeam.timeOff.retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      ) : (
        <Flex vertical gap={12}>
          {leave && (
            <Typography.Text type="secondary">
              {leave.start_date === leave.end_date ? leave.start_date : `${leave.start_date} – ${leave.end_date}`}
              {' · '}
              {t('myTeam.timeOff.tasksToMove', {
                count: data?.body?.summary.tasks_count ?? 0,
                hours: hours(data?.body?.summary.total_needed_hours ?? 0),
                defaultValue: '{{count}} task(s) · {{hours}} to move',
              })}
            </Typography.Text>
          )}

          {tasks.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={t('myTeam.timeOff.noAffectedTasks', { defaultValue: 'No tasks are affected.' })}
            />
          ) : (
            tasks.map(renderTask)
          )}

          {mode === 'approve' && (
            <Input.TextArea
              value={note}
              onChange={event => setNote(event.target.value)}
              maxLength={NOTE_MAX}
              showCount
              rows={2}
              placeholder={t('myTeam.timeOff.noteOptional', { defaultValue: 'Note (optional)' })}
              aria-label={t('myTeam.timeOff.note', { defaultValue: 'Note' })}
            />
          )}
          {decidable.length === 0 && tasks.length > 0 && (
            <Typography.Text type="secondary">
              {t('myTeam.timeOff.nothingToDecide', { defaultValue: 'Every task was already decided.' })}
            </Typography.Text>
          )}
        </Flex>
      )}
    </Modal>
  );
};

export default ResolveTasksDrawer;
