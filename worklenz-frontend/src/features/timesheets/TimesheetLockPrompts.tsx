import { useCallback, useEffect, useState } from 'react';
import { Button, Modal, notification } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { updateTaskTimeTracking } from '@/features/tasks/tasks.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAuthService } from '@/hooks/useAuth';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import logger from '@/utils/errorLogger';
import {
  LOCKED_WEEK_CODE,
  LOCKED_WEEK_EVENT,
  lockedWeekNotice,
  type ILockedWeek,
} from './locked-week';

interface StopPrompt {
  taskId: string;
  status: ILockedWeek['status'];
  canSaveToday: boolean;
  confirmingDiscard: boolean;
}

const parse = (data: unknown) => (typeof data === 'string' ? JSON.parse(data) : data);

/**
 * Everything the app says when a locked timesheet week refuses something: the timer-stop choice, a
 * refused timer start and a refused time-log write. Mounted once in the app shell, so several timer
 * controls for one task cannot open several prompts, and a task with no control on screen is covered.
 */
export const TimesheetLockPrompts = () => {
  const { t } = useTranslation('timesheets', { useSuspense: false });
  const { socket } = useSocket();
  const dispatch = useAppDispatch();
  const userId = useAuthService().getCurrentSession()?.id;
  const [notices, noticeHolder] = notification.useNotification();
  const [prompt, setPrompt] = useState<StopPrompt | null>(null);

  const showNotice = useCallback(
    (week: ILockedWeek) => {
      const { message, link } = lockedWeekNotice(week, userId);
      notices.warning({
        key: `timesheet-locked-${week.ownerId ?? userId}-${week.weekStart}`,
        message: t(message.key, { ...message.values, defaultValue: message.defaultValue }),
        description: link ? <Link to={link}>{t('locked.openWeek', { defaultValue: 'Open week' })}</Link> : undefined,
        duration: 8,
      });
    },
    [notices, t, userId]
  );

  useEffect(() => {
    const onRefusedWrite = (event: Event) => {
      event.preventDefault();
      showNotice((event as CustomEvent<ILockedWeek>).detail);
    };
    window.addEventListener(LOCKED_WEEK_EVENT, onRefusedWrite);
    return () => window.removeEventListener(LOCKED_WEEK_EVENT, onRefusedWrite);
  }, [showNotice]);

  useEffect(() => {
    if (!socket) return;

    const onTimerStop = (data: unknown) => {
      try {
        const reply = parse(data);
        if (reply?.code !== LOCKED_WEEK_CODE) return;
        const taskId = reply.task_id || reply.id;
        // The server kept the timer. "Stop and start" may already have cleared it on screen.
        if (reply.start_time) {
          dispatch(updateTaskTimeTracking({ taskId, timeTracking: new Date(reply.start_time).getTime() }));
        }
        setPrompt({
          taskId,
          status: reply.timesheetStatus,
          canSaveToday: reply.canSaveToday === true,
          confirmingDiscard: false,
        });
      } catch (error) {
        logger.error('Error handling a locked timer stop:', error);
      }
    };

    const onTimerError = (data: unknown) => {
      try {
        const reply = parse(data);
        if (reply?.code !== LOCKED_WEEK_CODE) return;
        showNotice({ weekStart: reply.weekStart, status: reply.timesheetStatus, openable: reply.openable });
      } catch (error) {
        logger.error('Error handling a refused timer start:', error);
      }
    };

    socket.on(SocketEvents.TASK_TIMER_STOP.toString(), onTimerStop);
    socket.on('timer-error', onTimerError);
    return () => {
      socket.off(SocketEvents.TASK_TIMER_STOP.toString(), onTimerStop);
      socket.off('timer-error', onTimerError);
    };
  }, [socket, dispatch, showNotice]);

  const stopWith = (choice: { save_today: true } | { discard: true }) => {
    if (!prompt) return;
    socket?.emit(SocketEvents.TASK_TIMER_STOP.toString(), JSON.stringify({ task_id: prompt.taskId, ...choice }));
    setPrompt(null);
  };
  const setConfirming = (confirmingDiscard: boolean) =>
    setPrompt(current => (current ? { ...current, confirmingDiscard } : current));

  const statusText = () =>
    prompt?.status === 'approved'
      ? t('locked.timer.approved', { defaultValue: 'This timer started in a week that is already approved.' })
      : t('locked.timer.submitted', { defaultValue: 'This timer started in a week that is already submitted.' });

  const cancel = (
    <Button key="cancel" onClick={() => setPrompt(null)}>
      {t('common.cancel', { defaultValue: 'Cancel' })}
    </Button>
  );

  return (
    <>
      {noticeHolder}
      {prompt && (
        <Modal
          open
          title={
            prompt.confirmingDiscard
              ? t('locked.timer.discardTitle', { defaultValue: 'Discard this timer?' })
              : t('locked.timer.title', { defaultValue: 'Timer not saved' })
          }
          onCancel={() => setPrompt(null)}
          footer={
            prompt.confirmingDiscard
              ? [
                  <Button key="back" onClick={() => setConfirming(false)}>
                    {t('locked.timer.back', { defaultValue: 'Back' })}
                  </Button>,
                  <Button key="confirm" danger type="primary" onClick={() => stopWith({ discard: true })}>
                    {t('locked.timer.confirmDiscard', { defaultValue: 'Discard time' })}
                  </Button>,
                ]
              : [
                  cancel,
                  <Button key="discard" danger onClick={() => setConfirming(true)}>
                    {t('locked.timer.discard', { defaultValue: 'Discard' })}
                  </Button>,
                  prompt.canSaveToday && (
                    <Button key="save" type="primary" onClick={() => stopWith({ save_today: true })}>
                      {t('locked.timer.saveToday', { defaultValue: 'Save to today' })}
                    </Button>
                  ),
                ]
          }
        >
          {prompt.confirmingDiscard ? (
            <p>{t('locked.timer.discardBody', { defaultValue: 'The time it recorded will be lost.' })}</p>
          ) : (
            <p>
              {statusText()}{' '}
              {prompt.canSaveToday
                ? t('locked.timer.askToday', { defaultValue: 'Save the time to today instead?' })
                : t('locked.timer.todayLocked', {
                    defaultValue: "Today's week is locked too, so it cannot be saved there. The timer is still running.",
                  })}
            </p>
          )}
        </Modal>
      )}
    </>
  );
};
