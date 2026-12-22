import React, { useState, useEffect, useCallback } from 'react';
import { Button, Typography, message } from '@/shared/antd-imports';
import { PlayCircleFilled } from '@/shared/antd-imports';
import { colors } from '@/styles/colors';
import { useSocket } from '@/socket/socketContext';
import { SocketEvents } from '@/shared/socket-events';
import { taskTimeLogsApiService } from '@/api/tasks/task-time-logs.api.service';
import { Modal } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { updateTaskTimeTracking } from '@/features/tasks/tasks.slice';

interface NavbarTimerProps {
  taskId: string;
  isRunning: boolean;
  startTime?: string;
  onTimerChange?: () => void; // Callback to refresh parent data
}

const NavbarTimer: React.FC<NavbarTimerProps> = ({
  taskId,
  isRunning,
  startTime,
  onTimerChange,
}) => {
  const [timeString, setTimeString] = useState('0m 0s');
  const [localRunning, setLocalRunning] = useState(isRunning);
  const dispatch = useAppDispatch();
  const { socket } = useSocket();
  const { t } = useTranslation('navbar');

  // Calculate elapsed time
  const calculateElapsedTime = useCallback(() => {
    if (!localRunning || !startTime) {
      setTimeString('0m 0s');
      return;
    }

    const start = new Date(startTime).getTime();
    const now = Date.now();
    const diff = Math.floor((now - start) / 1000);

    const hours = Math.floor(diff / 3600);
    const minutes = Math.floor((diff % 3600) / 60);
    const seconds = diff % 60;

    if (hours > 0) {
      setTimeString(`${hours}h ${minutes}m ${seconds}s`);
    } else {
      setTimeString(`${minutes}m ${seconds}s`);
    }
  }, [localRunning, startTime]);

  // Update timer every second
  useEffect(() => {
    if (!localRunning) {
      setTimeString('0m 0s');
      return;
    }

    calculateElapsedTime();
    const interval = setInterval(calculateElapsedTime, 1000);
    return () => clearInterval(interval);
  }, [localRunning, calculateElapsedTime]);

  // Sync with props
  useEffect(() => {
    setLocalRunning(isRunning);
  }, [isRunning]);

  const handleStartTimer = async () => {
    try {
      const startTimestamp = Date.now();
      // Check for conflicting timers
      const response = await taskTimeLogsApiService.getRunningTimers();
      const runningTimers = response.body || [];
      const conflictingTimer = runningTimers.find(timer => timer.task_id !== taskId);

      if (conflictingTimer) {
        Modal.confirm({
          title: t('timerButton.conflictTitle', { defaultValue: 'Timer Conflict' }),
          content: t('timerButton.conflictMessage', {
            taskName: conflictingTimer.task_name,
            projectName: conflictingTimer.project_name,
            defaultValue:
              'Another timer is running for "{{taskName}}" in project "{{projectName}}". Do you want to stop it and start this timer?',
          }),
          okText: t('timerButton.stopAndStart', { defaultValue: 'Stop and Start' }),
          cancelText: t('timerButton.cancel', { defaultValue: 'Cancel' }),
          onOk: () => {
            // Stop conflicting timer
            socket?.emit(
              SocketEvents.TASK_TIMER_STOP.toString(),
              JSON.stringify({ task_id: conflictingTimer.task_id })
            );
            dispatch(
              updateTaskTimeTracking({ taskId: conflictingTimer.task_id, timeTracking: null })
            );

            // Start new timer
            setTimeout(() => {
              socket?.emit(
                SocketEvents.TASK_TIMER_START.toString(),
                JSON.stringify({ task_id: taskId })
              );
              dispatch(updateTaskTimeTracking({ taskId, timeTracking: startTimestamp }));
              setLocalRunning(true);
              onTimerChange?.();
            }, 100);
          },
        });
      } else {
        // No conflict, start timer directly
        socket?.emit(SocketEvents.TASK_TIMER_START.toString(), JSON.stringify({ task_id: taskId }));
        dispatch(updateTaskTimeTracking({ taskId, timeTracking: startTimestamp }));
        setLocalRunning(true);
        onTimerChange?.();
      }
    } catch (error) {
      console.error('Error starting timer:', error);
    }
  };

  const handleStopTimer = () => {
    socket?.emit(SocketEvents.TASK_TIMER_STOP.toString(), JSON.stringify({ task_id: taskId }));
  };

  useEffect(() => {
    if (!socket) return;

    const handleTimerStop = (data: any) => {
      try {
        if (!data) return;
        const parsed = typeof data === 'string' ? JSON.parse(data) : data;
        const targetId = parsed?.task_id || parsed?.id;
        if (targetId === taskId) {
          // The week is submitted or approved: the server kept the timer running, so keep it running here too.
          if (parsed?.code === 'TIMESHEET_LOCKED') {
            message.error({
              content: t('timerButton.timesheetLocked', {
                defaultValue:
                  'This week is submitted or approved, so this timer cannot be saved into it. The timer is still running.',
              }),
              key: `timer-locked-${taskId}`,
            });
            return;
          }
          if (parsed?.over_limit) {
            setLocalRunning(true);
            if (parsed.start_time) {
              const startEpoch = new Date(parsed.start_time).getTime();
              dispatch(updateTaskTimeTracking({ taskId, timeTracking: startEpoch }));
            }
            const remaining = Number(parsed.remaining_seconds) || 0;
            const elapsed = Number(parsed.elapsed_seconds) || 0;
            const day = parsed.exceeded_day || '';
            const formatSecs = (s: number) => {
              const h = Math.floor(s / 3600);
              const m = Math.round((s % 3600) / 60);
              return `${h}h ${m}m`;
            };

            Modal.confirm({
              title: t('timerButton.dailyLimitExceededTitle', { defaultValue: 'Daily Time Limit Exceeded' }),
              content: t('timerButton.dailyLimitExceededDesc', {
                defaultValue: `Total logged time cannot exceed 24 hours per day. This timer ran for ${formatSecs(elapsed)}, but you only have ${formatSecs(remaining)} remaining for ${day}.`,
                elapsed: formatSecs(elapsed),
                remaining: formatSecs(remaining),
                day,
              }),
              okText: remaining > 0
                ? t('timerButton.logRemainingAllowance', {
                    defaultValue: `Log Remaining (${formatSecs(remaining)})`,
                    remaining: formatSecs(remaining),
                  })
                : t('timerButton.discardTimer', { defaultValue: 'Discard Timer' }),
              cancelText: t('timerButton.keepRunning', { defaultValue: 'Keep Running' }),
              onOk: () => {
                if (remaining > 0) {
                  socket?.emit(
                    SocketEvents.TASK_TIMER_STOP.toString(),
                    JSON.stringify({ task_id: taskId, override_seconds: remaining })
                  );
                } else {
                  socket?.emit(
                    SocketEvents.TASK_TIMER_STOP.toString(),
                    JSON.stringify({ task_id: taskId, discard: true })
                  );
                }
              },
            });
            return;
          }
          setLocalRunning(false);
          dispatch(updateTaskTimeTracking({ taskId, timeTracking: null }));
          onTimerChange?.();
        }
      } catch (err) {
        console.error('Error handling timer stop in NavbarTimer:', err);
      }
    };

    socket.on(SocketEvents.TASK_TIMER_STOP.toString(), handleTimerStop);
    return () => {
      socket.off(SocketEvents.TASK_TIMER_STOP.toString(), handleTimerStop);
    };
  }, [socket, taskId, dispatch, onTimerChange, t]);

  const renderStopIcon = () => {
    return (
      <span
        className="nz-icon"
        style={{ fontSize: 8, position: 'relative', top: -1, left: 0, right: 0, bottom: 0 }}
      >
        <svg viewBox="0 0 1024 1024" width="1em" height="1em" fill="currentColor">
          <path d="M864 64H160C107 64 64 107 64 160v704c0 53 43 96 96 96h704c53 0 96-43 96-96V160c0-53-43-96-96-96z"></path>
        </svg>
      </span>
    );
  };

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      {localRunning ? (
        <Button type="text" icon={renderStopIcon()} onClick={handleStopTimer} />
      ) : (
        <Button
          type="text"
          icon={<PlayCircleFilled style={{ color: colors.skyBlue, fontSize: 16 }} />}
          onClick={handleStartTimer}
        />
      )}
      <Typography.Text style={{ cursor: 'pointer', fontFamily: 'monospace' }}>
        {timeString}
      </Typography.Text>
    </div>
  );
};

export default NavbarTimer;
