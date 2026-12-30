import { useState } from 'react';
import { Button, Card, Tag, Tooltip, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { formatDeadline, getSubmitState, type Message } from '@/features/timesheets/submit-state';
import type { IMyTimesheetWeek, TimesheetStatus } from '@/types/timesheets/timesheets.types';
import { SubmitModal } from './SubmitModal';

/** Blocks the member fixes by changing hours read red. Every other hint is amber. */
const RED_HINTS = ['OVER_REQUIRED', 'STRICT_SUBMIT_SHORT'];

const STATUS: Record<TimesheetStatus, { color: string; label: string }> = {
  open: { color: 'default', label: 'Open' },
  submitted: { color: 'warning', label: 'Submitted' },
  approved: { color: 'success', label: 'Approved' },
  rejected: { color: 'error', label: 'Rejected' },
};

/** The week's status, deadline and approvers, with the Submit or Resubmit button. */
export const SubmitBar = ({ week }: { week: IMyTimesheetWeek }) => {
  const { t } = useTranslation('timesheets');
  const [modalOpen, setModalOpen] = useState(false);
  const translate = (item: Message) => t(item.key, { ...item.values, defaultValue: item.defaultValue });

  const submit = getSubmitState(week);
  const isFuture = week.canSubmit.code === 'FUTURE_WEEK';
  const status = STATUS[week.status];
  const approverNames = week.approvers.map(approver => approver.name).filter(Boolean).join(', ');
  const label =
    week.status === 'rejected'
      ? t('submit.resubmit', { defaultValue: 'Resubmit' })
      : t('submit.submit', { defaultValue: 'Submit' });

  const button = (
    <Button
      type="primary"
      disabled={submit.blocked}
      aria-describedby={submit.hint ? 'timesheet-submit-hint' : undefined}
      onClick={() => setModalOpen(true)}
    >
      {label}
    </Button>
  );

  return (
    <Card size="small">
      <section
        aria-label={t('submit.sectionLabel', { defaultValue: 'Timesheet submission' })}
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div>
          <div className="flex items-center gap-2">
            <Typography.Text strong>{t('submit.sectionLabel', { defaultValue: 'Timesheet submission' })}</Typography.Text>
            <Tag color={status.color} data-testid="week-status">
              {t(`status.${week.status}`, { defaultValue: status.label })}
            </Tag>
          </div>
          <Typography.Text type="secondary">
            {t('submit.due', { at: formatDeadline(week.submitDueAt), defaultValue: 'Due {{at}}' })}
            {' · '}
            {approverNames
              ? t('submit.approvers', {
                  count: week.approvers.length,
                  names: approverNames,
                  defaultValue: 'Approvers: {{names}}',
                })
              : t('submit.noApprover', { defaultValue: 'No approver: approved as soon as you submit' })}
          </Typography.Text>
        </div>
        {!isFuture && (
          <div className="flex flex-wrap items-center gap-3">
            {submit.hint && (
              <Typography.Text id="timesheet-submit-hint" type={RED_HINTS.includes(week.canSubmit.code ?? '') ? 'danger' : 'warning'}>
                {translate(submit.hint)}
              </Typography.Text>
            )}
            {submit.tooltip ? (
              <Tooltip title={translate(submit.tooltip)}>
                {/* A disabled button gets no focus or pointer events, so the wrapper carries the tooltip. */}
                <span tabIndex={0}>{button}</span>
              </Tooltip>
            ) : (
              button
            )}
          </div>
        )}
      </section>
      {modalOpen && <SubmitModal week={week} onClose={() => setModalOpen(false)} />}
    </Card>
  );
};
