import React, { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { ClockCircleOutlined } from '@/shared/icons';
import { useTranslation } from 'react-i18next';
import {
  useFetchTimeOffConflictsQuery,
  useFetchTimeOffPendingCountQuery,
  useFetchTimeOffQuery,
} from '@/api/schedule/scheduleApi';
import { useTimeOffRole } from '@/hooks/useTimeOffRole';

export const TIME_OFF_TAB_PATH = '/worklenz/home/my-team?tab=time-off';

/**
 * What only Owner and Admin see on the Planner besides approved leave: requests waiting for a
 * decision, and approved leave that still has tasks to sort out. Members and Team Leads get
 * nothing here (the server refuses them too), so no one learns about anyone else's pending leave.
 * Pending leave never reduces capacity: it is drawn on top as a marker only.
 */
export const useLeaveMarkers = (startDate?: string, endDate?: string) => {
  const { isApprover } = useTimeOffRole();
  const range = !!startDate && !!endDate;

  const { data: pendingData } = useFetchTimeOffQuery(
    { startDate, endDate, status: 'pending', activeTeamOnly: true },
    { skip: !isApprover || !range }
  );
  const { data: countData } = useFetchTimeOffPendingCountQuery(undefined, { skip: !isApprover });
  const { data: conflictData } = useFetchTimeOffConflictsQuery({ startDate, endDate }, { skip: !isApprover || !range });

  return useMemo(() => {
    const pending = (pendingData?.body || []).filter(entry => (entry.status ?? 'approved') === 'pending');
    const conflicts = conflictData?.body || [];
    const within = (from: string, to: string, date: string) => date >= from.slice(0, 10) && date <= to.slice(0, 10);
    return {
      isApprover,
      pendingCount: countData?.body?.count ?? 0,
      isPending: (memberId: string, date: string) =>
        pending.some(entry => entry.team_member_id === memberId && within(entry.start_date, entry.end_date, date)),
      hasConflict: (memberId: string, date: string) =>
        conflicts.some(item => item.team_member_id === memberId && within(item.start_date, item.end_date, date)),
    };
  }, [isApprover, pendingData, conflictData, countData]);
};

/** Header badge for Owner/Admin: opens the time off tab. */
export const PendingLeaveBadge: React.FC<{ count: number }> = ({ count }) => {
  const { t } = useTranslation('schedule');
  if (count <= 0) return null;
  return (
    <Link
      to={TIME_OFF_TAB_PATH}
      data-testid="pending-leave-badge"
      style={{ fontSize: 12, fontWeight: 500, color: 'var(--wl-text-2)', whiteSpace: 'nowrap' }}
    >
      <ClockCircleOutlined style={{ marginInlineEnd: 4, color: 'var(--ant-color-warning)' }} />
      {t('pendingTimeOff', { count, defaultValue: '{{count}} pending' })}
    </Link>
  );
};

/** A striped "Pending" strip and/or a "Conflict" label inside a day cell. */
export const LeaveCellMarkers: React.FC<{ pending: boolean; conflict: boolean }> = ({ pending, conflict }) => {
  const { t } = useTranslation('schedule');
  if (!pending && !conflict) return null;
  return (
    <>
      {pending && (
        <div
          data-testid="pending-leave-marker"
          style={{
            fontSize: 11,
            fontWeight: 600,
            textAlign: 'center',
            margin: '2px 0',
            color: '#8c6d00',
            background: 'repeating-linear-gradient(45deg, #fff7e0, #fff7e0 4px, #ffe9a8 4px, #ffe9a8 8px)',
            borderRadius: 6,
          }}
        >
          {t('pendingLeave', { defaultValue: 'Pending' })}
        </div>
      )}
      {conflict && (
        <div
          data-testid="leave-conflict-marker"
          style={{ fontSize: 11, fontWeight: 600, textAlign: 'center', margin: '2px 0', color: '#c62a2f' }}
        >
          ⚠ {t('leaveConflict', { defaultValue: 'Conflict' })}
        </div>
      )}
    </>
  );
};
