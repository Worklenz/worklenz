import { Alert, Button, Drawer, Skeleton, Tag, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useGetApprovalDetailQuery } from '@/api/timesheets/timesheets.api';
import { formatHours } from '@/features/timesheets/format-hours';
import { formatStamp } from '@/features/timesheets/submit-state';
import type { ApprovalActions } from '@/features/timesheets/useApprovalActions';
import { formatWeekLabel } from '@/features/timesheets/week-label';
import type { IApprovalDetail } from '@/types/timesheets/timesheets.types';
import { HistoryTimeline } from '../my-week/HistoryTimeline';
import { ActionNoticeAlert } from './ActionNoticeAlert';
import { ReviewGrid } from './ReviewGrid';
import { StatusTag } from './StatusTag';
import type { ReasonAction } from './ReasonModal';

interface ReviewDrawerProps {
  timesheetId: string;
  actions: ApprovalActions;
  canRejectApproved: boolean;
  /** For an open or rejected week the member can still open; null otherwise. */
  reminder: { sent: boolean; send: () => void } | null;
  onClose: () => void;
  onReason: (action: ReasonAction, week: IApprovalDetail) => void;
}

const Banners = ({ week }: { week: IApprovalDetail }) => {
  const { t } = useTranslation('timesheets');
  const { status, decision, previousRejection } = week;
  const at = decision ? formatStamp(decision.at) : '';
  return (
    <>
      {status === 'rejected' && (
        <Alert
          type="error"
          showIcon
          message={t('approvals.banner.rejected', {
            by: decision?.by ?? '',
            at,
            defaultValue: 'Rejected by {{by}} · {{at}}',
          })}
          description={previousRejection?.reason}
        />
      )}
      {status === 'approved' && (
        <Alert
          type="success"
          showIcon
          message={
            decision?.auto
              ? t('approvals.banner.autoApproved', {
                  at,
                  defaultValue: 'Approved automatically · {{at}}',
                })
              : t('approvals.banner.approved', {
                  by: decision?.by ?? '',
                  at,
                  defaultValue: 'Approved by {{by}} · {{at}}',
                })
          }
        />
      )}
      {week.short && (
        <Alert
          type="warning"
          showIcon
          message={t('approvals.banner.short', {
            missing: formatHours(week.availableSeconds),
            required: formatHours(week.requiredSeconds),
            defaultValue: 'Submitted {{missing}} hrs short of {{required}}',
          })}
          description={
            week.submitNote
              ? undefined
              : t('approvals.banner.noNote', {
                  defaultValue: 'No note was added. Check before approving.',
                })
          }
        />
      )}
      {status === 'submitted' && previousRejection && (
        <Alert
          type="info"
          showIcon
          message={t('approvals.banner.resubmitted', {
            defaultValue: 'Resubmitted after a rejection',
          })}
          description={t('approvals.banner.asked', {
            by: previousRejection.by ?? '',
            reason: previousRejection.reason,
            defaultValue: '{{by}} had asked: “{{reason}}”',
          })}
        />
      )}
      {status === 'open' && (
        <Alert
          type="info"
          showIcon
          message={t('approvals.banner.open', { defaultValue: 'Not submitted yet' })}
        />
      )}
    </>
  );
};

/** One week for review, read only. Actions send the version and totals shown here. */
export const ReviewDrawer = ({
  timesheetId,
  actions,
  canRejectApproved,
  reminder,
  onClose,
  onReason,
}: ReviewDrawerProps) => {
  const { t } = useTranslation('timesheets');
  const {
    currentData: week,
    isError,
    isFetching,
    refetch,
  } = useGetApprovalDetailQuery(timesheetId, {
    refetchOnMountOrArgChange: true,
  });
  const name = week?.member.name ?? '';
  const busy = actions.busy || isFetching;

  const waiting = week && (week.status === 'open' || week.status === 'rejected');
  const footer = week && (!waiting || reminder) && (
    <div className="flex flex-wrap justify-end gap-2">
      {waiting && reminder && (
        <Button disabled={busy || reminder.sent} onClick={reminder.send}>
          {reminder.sent
            ? t('approvals.actions.reminded', { defaultValue: 'Reminded today' })
            : t('approvals.actions.sendReminder', { defaultValue: 'Send reminder' })}
        </Button>
      )}
      {week.status === 'approved' && (
        <Button disabled={busy} onClick={() => onReason('reopen', week)}>
          {t('approvals.actions.reopen', { defaultValue: 'Reopen' })}
        </Button>
      )}
      {(week.status === 'submitted' || (week.status === 'approved' && canRejectApproved)) && (
        <Button danger disabled={busy} onClick={() => onReason('reject', week)}>
          {t('approvals.actions.reject', { defaultValue: 'Reject' })}
        </Button>
      )}
      {week.status === 'submitted' && (
        <Button
          type="primary"
          disabled={busy}
          onClick={() =>
            actions.approve({
              id: week.timesheetId,
              name,
              version: week.version,
              requiredSeconds: week.requiredSeconds,
              reportedSeconds: week.reportedSeconds,
            })
          }
        >
          {t('approvals.actions.approveTimesheet', { defaultValue: 'Approve timesheet' })}
        </Button>
      )}
    </div>
  );

  return (
    <Drawer
      open
      width="min(1000px, 100vw)"
      onClose={onClose}
      title={
        week ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>{name}</span>
            <Typography.Text type="secondary">
              {formatWeekLabel(week.weekStart, week.weekEnd)}
            </Typography.Text>
            <StatusTag status={week.status} />
          </div>
        ) : (
          t('approvals.drawer.title', { defaultValue: 'Weekly timesheet' })
        )
      }
      footer={footer || null}
    >
      <div className="flex flex-col gap-4">
        <ActionNoticeAlert notice={actions.notice} onClose={actions.clearNotice} />
        {isError && !week && (
          <Alert
            type="error"
            showIcon
            message={t('approvals.drawer.error', { defaultValue: 'Could not load this timesheet' })}
            action={
              <Button size="small" onClick={() => refetch()}>
                {t('common.retry', { defaultValue: 'Try again' })}
              </Button>
            }
          />
        )}
        {!week && !isError && (
          <div
            role="status"
            aria-busy="true"
            aria-label={t('approvals.drawer.loading', { defaultValue: 'Loading the timesheet' })}
          >
            <Skeleton active />
          </div>
        )}
        {week && (
          <>
            <dl className="m-0 flex flex-wrap gap-6">
              {[
                {
                  key: 'available',
                  label: t('summary.available', { defaultValue: 'Available time' }),
                  seconds: week.availableSeconds,
                },
                {
                  key: 'reported',
                  label: t('summary.reported', { defaultValue: 'Reported time' }),
                  seconds: week.reportedSeconds,
                },
                {
                  key: 'required',
                  label: t('summary.required', { defaultValue: 'Required time' }),
                  seconds: week.requiredSeconds,
                },
              ].map(figure => (
                <div key={figure.key}>
                  <dt>
                    <Typography.Text type="secondary">{figure.label}</Typography.Text>
                  </dt>
                  <dd className="m-0">
                    <Typography.Text strong>
                      {t('approvals.hours', {
                        hours: formatHours(figure.seconds),
                        defaultValue: '{{hours}} hrs',
                      })}
                    </Typography.Text>
                  </dd>
                </div>
              ))}
            </dl>
            <Banners week={week} />
            <ReviewGrid week={week} />
            {week.submitNote && (
              <div>
                <Typography.Text strong>
                  {t('approvals.drawer.note', { name, defaultValue: 'Note from {{name}}' })}
                </Typography.Text>
                <Typography.Paragraph style={{ marginBottom: 0 }}>
                  {week.submitNote}
                </Typography.Paragraph>
              </div>
            )}
            {week.approvers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Typography.Text strong>
                  {t('approvals.drawer.approvers', { defaultValue: 'Approvers' })}
                </Typography.Text>
                {week.approvers.map(approver => (
                  <Tag key={approver.id}>{approver.name}</Tag>
                ))}
              </div>
            )}
            <HistoryTimeline events={week.events} />
          </>
        )}
      </div>
    </Drawer>
  );
};
