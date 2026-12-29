import { useEffect } from 'react';
import { timesheetsApi } from '@/api/timesheets/timesheets.api';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { SocketEvents } from '@/shared/socket-events';
import { useSocket } from '@/socket/socketContext';

/** When a week changes on the server, the open grid, queue, drawer and badge refetch. */
export function useTimesheetLiveRefresh(): void {
  const { socket } = useSocket();
  const dispatch = useAppDispatch();

  useEffect(() => {
    if (!socket) return;
    const event = SocketEvents.TIMESHEET_UPDATED.toString();
    const refetch = () => {
      dispatch(
        timesheetsApi.util.invalidateTags([
          'MyWeek',
          'ApprovalQueue',
          'ApprovalDetail',
          'PendingCount',
        ])
      );
    };
    socket.on(event, refetch);
    return () => {
      socket.off(event, refetch);
    };
  }, [socket, dispatch]);
}
