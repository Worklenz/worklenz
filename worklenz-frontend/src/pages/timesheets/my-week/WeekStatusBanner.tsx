import { useState, type ReactNode } from 'react';
import { Alert, Avatar, Button, Card, Tag, Typography, theme } from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { useRecallWeekMutation } from '@/api/timesheets/timesheets.api';
import { formatDeadline, formatStamp, transitionError, type Message } from '@/features/timesheets/submit-state';
import { formatWeekLabel } from '@/features/timesheets/week-label';
import type { IMyTimesheetWeek } from '@/types/timesheets/timesheets.types';

interface WeekStatusBannerProps {
  week: IMyTimesheetWeek;
  onFixEntries: () => void;
}

/** One banner for where the week stands. Order: rejected, submitted, approved, upcoming, overdue. */
export const WeekStatusBanner = ({ week, onFixEntries }: WeekStatusBannerProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const [recallWeek, { isLoading: recalling }] = useRecallWeekMutation();
  const [error, setError] = useState<Message | null>(null);

  const recall = async () => {
    setError(null);
    try {
      await recallWeek({ week: week.weekStart, version: week.version ?? undefined }).unwrap();
    } catch (refused) {
      setError(transitionError(refused));
    }
  };

  const someone = t('submit.modal.approver', { defaultValue: 'Your approver' });
  let banner: ReactNode = null;

  if (week.preApprovals) {
    banner = (
      <Alert
        type="info"
        showIcon
        message={t('banner.preApprovals', {
          defaultValue: 'This week is from before approvals were turned on. It counts as approved.',
        })}
        description={t('banner.preApprovalsHint', { defaultValue: 'Edit these through Log time as before.' })}
      />
    );
  } else if (week.beforeJoining) {
    banner = (
      <Alert
        type="info"
        showIcon
        message={t('banner.beforeJoining', {
          defaultValue: 'This week ended before you joined. No timesheet is needed.',
        })}
      />
    );
  } else if (week.status === 'rejected') {
    const by = week.rejection?.by ?? someone;
    banner = (
      <Card size="small" style={{ borderColor: token.colorErrorBorder }}>
        <section aria-labelledby="timesheet-rejected-title" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Tag color="error">{t('status.rejected', { defaultValue: 'Rejected' })}</Tag>
            <Typography.Text strong id="timesheet-rejected-title">
              {t('banner.rejected.title', {
                range: formatWeekLabel(week.weekStart, week.weekEnd),
                defaultValue: 'Your timesheet for {{range}} was sent back',
              })}
            </Typography.Text>
          </div>
          <div className="flex items-start gap-3">
            <Avatar aria-hidden src={week.decision?.avatarUrl ?? undefined}>
              {by.charAt(0)}
            </Avatar>
            <div>
              <Typography.Text type="secondary">
                <Typography.Text strong>{by}</Typography.Text>
                {week.rejection?.at ? ` · ${formatStamp(week.rejection.at)}` : ''}
              </Typography.Text>
              {week.rejection?.reason && (
                <blockquote
                  style={{ margin: '4px 0 0', paddingInlineStart: 12, borderInlineStart: `3px solid ${token.colorErrorBorder}` }}
                >
                  {week.rejection.reason}
                </blockquote>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <ol style={{ margin: 0, paddingInlineStart: 18, listStyle: 'decimal' }}>
              <li>{t('banner.rejected.step1', { defaultValue: 'Change the entries below. The week is unlocked.' })}</li>
              <li>{t('banner.rejected.step2', { name: by, defaultValue: 'Press Resubmit. {{name}} gets a new request.' })}</li>
            </ol>
            <Button danger type="primary" onClick={onFixEntries}>
              {t('banner.rejected.fix', { defaultValue: 'Fix entries' })}
            </Button>
          </div>
        </section>
      </Card>
    );
  } else if (week.status === 'submitted') {
    const names = week.approvers.map(approver => approver.name).filter(Boolean).join(', ') || someone;
    banner = (
      <Alert
        type="warning"
        showIcon
        message={t('banner.submitted.title', {
          at: week.submittedAt ? formatStamp(week.submittedAt) : '',
          names,
          defaultValue: 'Submitted {{at}} · waiting for {{names}}',
        })}
        description={t('banner.submitted.body', {
          defaultValue: 'Entries are read-only while it is reviewed. Recall it if you need to change something.',
        })}
        action={
          <Button size="small" loading={recalling} onClick={recall}>
            {t('banner.submitted.recall', { defaultValue: 'Recall' })}
          </Button>
        }
      />
    );
  } else if (week.status === 'approved') {
    const at = week.decision?.at ? formatStamp(week.decision.at) : '';
    const locked = week.editable
      ? t('banner.approved.counts', { defaultValue: 'This week counts in reports.' })
      : t('banner.approved.locked', { defaultValue: 'This week is locked and counts in reports.' });
    banner = (
      <Alert
        type="success"
        showIcon
        message={
          week.decision?.auto
            ? t('banner.approved.auto', { at, defaultValue: 'Approved automatically · {{at}}' })
            : t('banner.approved.title', {
                name: week.decision?.by ?? someone,
                at,
                defaultValue: 'Approved by {{name}} · {{at}}',
              })
        }
        description={
          week.decision?.auto
            ? `${t('banner.approved.autoBody', { defaultValue: 'Nobody else can approve your week.' })} ${locked}`
            : locked
        }
      />
    );
  } else if (week.canSubmit.code === 'FUTURE_WEEK') {
    banner = (
      <Alert
        type="info"
        showIcon
        message={t('banner.future.title', { defaultValue: 'Upcoming week' })}
        description={t('banner.future.body', {
          defaultValue: 'This week has not started yet, so it cannot be edited or submitted.',
        })}
      />
    );
  } else if (week.overdue) {
    const backWeeks = dayjs(week.window.currentWeekStart).diff(week.window.earliest, 'week');
    banner = (
      <Alert
        type="error"
        showIcon
        message={t('banner.overdue.title', {
          at: formatDeadline(week.submitDueAt),
          defaultValue: 'Not submitted · the deadline was {{at}}',
        })}
        description={
          week.weekStart < week.window.earliest
            ? // Older than the window: it opens because it was submitted before.
              t('banner.overdue.older', { defaultValue: 'You can still submit this week.' })
            : t('banner.overdue.body', {
                count: backWeeks,
                defaultValue: 'You can still submit this week while it is within the last {{count}} weeks.',
              })
        }
      />
    );
  }

  return (
    <>
      {error && <Alert type="error" showIcon message={t(error.key, { defaultValue: error.defaultValue })} />}
      {banner}
    </>
  );
};
