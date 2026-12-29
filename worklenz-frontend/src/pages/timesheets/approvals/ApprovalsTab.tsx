import { useState } from 'react';
import { Alert, Button, Empty, Skeleton } from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useGetApprovalQueueQuery } from '@/api/timesheets/timesheets.api';
import { useApprovalActions, type ApproveTarget } from '@/features/timesheets/useApprovalActions';
import type { IApprovalQueue, IApprovalRow } from '@/types/timesheets/timesheets.types';
import { WeekNavigator } from '../my-week/WeekNavigator';
import { ActionNoticeAlert } from './ActionNoticeAlert';
import { ApprovalQueueTable, memberName } from './ApprovalQueueTable';
import { ApprovalsHeader, type StatusFilter } from './ApprovalsHeader';
import { ReasonModal, type ReasonAction } from './ReasonModal';
import { ReviewDrawer } from './ReviewDrawer';
import { ShortConfirmModal } from './ShortConfirmModal';

const WEEK_PARAM = 'week';
/** The timesheet in the review drawer, so a notification can link straight to it. */
const OPEN_PARAM = 'open';

const shift = (day: string, days: number) =>
  dayjs(`${day}T00:00:00`).add(days, 'day').format('YYYY-MM-DD');

/** Back window only: the queue gives its limits, the steps between them are weeks. */
const navigatorWindow = ({ weekStart, window }: IApprovalQueue) => ({
  earliest: window.earliest,
  latest: window.latest,
  currentWeekStart: window.latest,
  previous: weekStart > window.earliest ? shift(weekStart, -7) : null,
  next: weekStart < window.latest ? shift(weekStart, 7) : null,
});

const approveTarget = (row: IApprovalRow): ApproveTarget => ({
  id: row.timesheetId as string,
  name: memberName(row),
  version: row.version as number,
  requiredSeconds: row.requiredSeconds,
  reportedSeconds: row.reportedSeconds,
});

const canRemind = (row: IApprovalRow) => row.remindable && !row.remindedToday;

interface ReasonTarget {
  action: ReasonAction;
  id: string;
  version: number;
  name: string;
}

export const ApprovalsTab = () => {
  const { t } = useTranslation('timesheets');
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedWeek = searchParams.get(WEEK_PARAM) ?? undefined;
  const [teamId, setTeamId] = useState<string>();
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [selected, setSelected] = useState<string[]>([]);
  const openId = searchParams.get(OPEN_PARAM);
  const [reasonFor, setReasonFor] = useState<ReasonTarget | null>(null);
  const actions = useApprovalActions();

  const {
    data: queue,
    isLoading,
    isFetching,
    isError,
    refetch,
  } = useGetApprovalQueueQuery({ week: requestedWeek, teamId }, { refetchOnMountOrArgChange: 30 });

  const clearSelection = () => setSelected([]);
  const setOpenId = (id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set(OPEN_PARAM, id);
    else next.delete(OPEN_PARAM);
    setSearchParams(next, { replace: true });
  };
  const selectWeek = (weekStart: string) => {
    const next = new URLSearchParams(searchParams);
    if (queue && weekStart === queue.window.latest) next.delete(WEEK_PARAM);
    else next.set(WEEK_PARAM, weekStart);
    next.delete(OPEN_PARAM);
    clearSelection();
    actions.clearNotice();
    setSearchParams(next);
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={t('approvals.loading', { defaultValue: 'Loading approvals' })}
      >
        <Skeleton active paragraph={{ rows: 4 }} />
      </div>
    );
  }

  // The drawer's reminder shares the table's row, so both show the same "Reminded today".
  const openRow = queue?.rows.find(row => row.timesheetId === openId);
  const canRejectApproved = !!queue && queue.weekStart >= queue.window.backEarliest;
  const remind = (targets: IApprovalRow[]) =>
    queue
      ? actions.remind(
          queue.weekStart,
          targets.map(row => ({ id: row.member.id, name: memberName(row) }))
        )
      : Promise.resolve();

  const overlays = (
    <>
      {openId && (
        <ReviewDrawer
          timesheetId={openId}
          actions={actions}
          canRejectApproved={canRejectApproved}
          reminder={
            openRow?.remindable
              ? { sent: openRow.remindedToday, send: () => remind([openRow]) }
              : null
          }
          onClose={() => {
            setOpenId(null);
            actions.clearNotice();
          }}
          onReason={(action, week) =>
            setReasonFor({
              action,
              id: week.timesheetId,
              version: week.version,
              name: week.member.name ?? '',
            })
          }
        />
      )}
      {reasonFor && (
        <ReasonModal
          action={reasonFor.action}
          name={reasonFor.name}
          busy={actions.busy}
          onCancel={() => setReasonFor(null)}
          onConfirm={async reason => {
            // Closed on a refusal too: the notice says why and the week is reloaded.
            await actions[reasonFor.action](reasonFor, reason);
            setReasonFor(null);
          }}
        />
      )}
      <ShortConfirmModal
        weeks={actions.shortWeeks}
        onCancel={actions.cancelShort}
        onConfirm={actions.confirmShort}
      />
    </>
  );

  if (isError || !queue) {
    return (
      <div className="flex flex-col gap-4">
        {!openId && <ActionNoticeAlert notice={actions.notice} onClose={actions.clearNotice} />}
        <Alert
          type="error"
          showIcon
          message={t('approvals.loadError', { defaultValue: 'Could not load approvals' })}
          description={t('myWeek.errorBody', {
            defaultValue: 'Check your connection and try again.',
          })}
          action={
            <Button size="small" onClick={() => refetch()}>
              {t('common.retry', { defaultValue: 'Try again' })}
            </Button>
          }
        />
        {overlays}
      </div>
    );
  }

  const rows = queue.rows.filter(row => filter === 'all' || row.status === filter);
  // Only what is listed counts as selected, so a filter cannot act on hidden rows.
  const chosen = rows.filter(row => selected.includes(row.member.id));
  const toApprove = chosen.filter(row => row.status === 'submitted');
  const toRemind = chosen.filter(canRemind);
  const weekEnd = shift(queue.weekStart, 6);
  return (
    <div className="flex flex-col gap-4">
      <WeekNavigator
        weekStart={queue.weekStart}
        weekEnd={weekEnd}
        window={navigatorWindow(queue)}
        busy={isFetching}
        onSelectWeek={selectWeek}
      />
      {!openId && <ActionNoticeAlert notice={actions.notice} onClose={actions.clearNotice} />}
      {queue.rows.length === 0 && !teamId ? (
        <Empty
          description={t('approvals.empty', {
            defaultValue: 'No timesheets to review for this week.',
          })}
        />
      ) : (
        <div className="flex flex-col gap-3" aria-busy={isFetching}>
          <ApprovalsHeader
            queue={queue}
            filter={filter}
            onFilter={value => {
              setFilter(value);
              clearSelection();
            }}
            teamId={teamId}
            onTeam={value => {
              setTeamId(value);
              clearSelection();
            }}
            selected={chosen.length}
            approvable={toApprove.length}
            remindable={toRemind.length}
            busy={actions.busy || isFetching}
            onApproveSelected={async () => {
              await actions.approveSelected(toApprove.map(approveTarget));
              clearSelection();
            }}
            onRemindSelected={async () => {
              await remind(toRemind);
              clearSelection();
            }}
            onClear={clearSelection}
          />
          <ApprovalQueueTable
            rows={rows}
            selected={chosen.map(row => row.member.id)}
            onSelect={setSelected}
            busy={actions.busy || isFetching}
            canRejectApproved={canRejectApproved}
            onOpen={row => {
              actions.clearNotice();
              setOpenId(row.timesheetId);
            }}
            onApprove={row => actions.approve(approveTarget(row))}
            onReject={row =>
              setReasonFor({
                action: 'reject',
                id: row.timesheetId as string,
                version: row.version as number,
                name: memberName(row),
              })
            }
            onRemind={row => remind([row])}
          />
        </div>
      )}
      {overlays}
    </div>
  );
};
