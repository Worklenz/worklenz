import { useRef } from 'react';
import { Alert, Button, Skeleton } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useGetMyWeekQuery } from '@/api/timesheets/timesheets.api';
import { useTimesheetRole } from '@/features/timesheets/useTimesheetRole';
import { HistoryTimeline } from './HistoryTimeline';
import { RejectedWeeksStrip } from './RejectedWeeksStrip';
import { SubmitBar } from './SubmitBar';
import { SummaryCards } from './SummaryCards';
import { WeekGrid } from './WeekGrid';
import { WeekNavigator } from './WeekNavigator';
import { WeekStatusBanner } from './WeekStatusBanner';

const WEEK_PARAM = 'week';

/** The requested week lives in `?week=` so a link or a reload keeps it. Absent means the current week. */
export const MyWeekTab = () => {
  const { t } = useTranslation('timesheets');
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedWeek = searchParams.get(WEEK_PARAM) ?? undefined;
  // Without approvals in the plan there is nothing to submit: the grid stands alone.
  const { approvalsLocked } = useTimesheetRole();
  const gridRef = useRef<HTMLDivElement>(null);

  const fixEntries = () => {
    gridRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    gridRef.current?.querySelector('input')?.focus({ preventScroll: true });
  };

  // `data` keeps the previous week while the next one loads, so the navigator does not flicker away.
  const { data: week, currentData, isLoading, isFetching, isError, refetch } = useGetMyWeekQuery(requestedWeek);

  const selectWeek = (weekStart: string) => {
    const next = new URLSearchParams(searchParams);
    if (week && weekStart === week.window.currentWeekStart) next.delete(WEEK_PARAM);
    else next.set(WEEK_PARAM, weekStart);
    setSearchParams(next);
  };

  if (isLoading) {
    return (
      <div role="status" aria-busy="true" aria-label={t('myWeek.loading', { defaultValue: 'Loading your timesheet' })}>
        <Skeleton active paragraph={{ rows: 3 }} />
      </div>
    );
  }

  if (isError || !week) {
    return (
      <Alert
        type="error"
        showIcon
        message={t('myWeek.errorTitle', { defaultValue: 'Could not load this week' })}
        description={t('myWeek.errorBody', { defaultValue: 'Check your connection and try again.' })}
        action={
          <Button size="small" onClick={() => refetch()}>
            {t('common.retry', { defaultValue: 'Try again' })}
          </Button>
        }
      />
    );
  }

  const showing = currentData ?? week;
  return (
    <div className="flex flex-col gap-4">
      {!approvalsLocked && (
        <RejectedWeeksStrip
          weeks={showing.rejectedWeeks.filter(item => item.weekStart !== showing.weekStart)}
          onOpen={selectWeek}
        />
      )}
      <div aria-busy={isFetching}>
        <SummaryCards week={showing} />
      </div>
      {!approvalsLocked && <WeekStatusBanner key={showing.weekStart} week={showing} onFixEntries={fixEntries} />}
      <div ref={gridRef}>
        <WeekGrid
          week={showing}
          busy={isFetching}
          showReadOnlyNotice={approvalsLocked}
          navigation={
            <WeekNavigator
              weekStart={showing.weekStart}
              weekEnd={showing.weekEnd}
              window={showing.window}
              busy={isFetching}
              onSelectWeek={selectWeek}
            />
          }
        />
      </div>
      {!approvalsLocked && !showing.preApprovals && !showing.beforeJoining && (
        <>
          <SubmitBar key={showing.weekStart} week={showing} />
          <HistoryTimeline events={showing.events} />
        </>
      )}
    </div>
  );
};
