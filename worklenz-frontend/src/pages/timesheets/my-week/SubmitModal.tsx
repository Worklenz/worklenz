import { useState } from 'react';
import { Alert, Input, Modal, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useSubmitWeekMutation } from '@/api/timesheets/timesheets.api';
import { formatHours } from '@/features/timesheets/format-hours';
import { transitionError, type Message } from '@/features/timesheets/submit-state';
import { useTimesheetTracking } from '@/features/timesheets/useTimesheetTracking';
import { formatWeekLabel } from '@/features/timesheets/week-label';
import { evt_timesheet_submitted } from '@/shared/worklenz-analytics-events';
import type { IMyTimesheetWeek } from '@/types/timesheets/timesheets.types';

const MAX_NOTE_LENGTH = 2000;

interface SubmitModalProps {
  week: IMyTimesheetWeek;
  onClose: () => void;
}

/** Confirms a submit or resubmit with an optional note. Mounted only while open. */
export const SubmitModal = ({ week, onClose }: SubmitModalProps) => {
  const { t } = useTranslation('timesheets');
  const [note, setNote] = useState('');
  const [error, setError] = useState<Message | null>(null);
  const [submitWeek, { isLoading }] = useSubmitWeekMutation();
  const track = useTimesheetTracking();

  const resubmit = week.status === 'rejected';
  const shortSeconds = week.requiredSeconds - week.reportedSeconds;
  const title = resubmit
    ? t('submit.modal.resubmitTitle', { defaultValue: 'Resubmit timesheet' })
    : t('submit.modal.title', { defaultValue: 'Submit timesheet' });

  const confirm = async () => {
    setError(null);
    try {
      await submitWeek({
        week: week.weekStart,
        note: note.trim() || undefined,
        version: week.version ?? undefined,
      }).unwrap();
      track(evt_timesheet_submitted, { short: shortSeconds > 0 });
      onClose();
    } catch (refused) {
      setError(transitionError(refused));
    }
  };

  return (
    <Modal
      open
      title={title}
      okText={
        resubmit
          ? t('submit.resubmit', { defaultValue: 'Resubmit' })
          : t('submit.submit', { defaultValue: 'Submit' })
      }
      cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
      confirmLoading={isLoading}
      onOk={confirm}
      onCancel={onClose}
    >
      <div className="flex flex-col gap-3">
        <Typography.Text type="secondary">
          {t('submit.modal.summary', {
            range: formatWeekLabel(week.weekStart, week.weekEnd),
            reported: formatHours(week.reportedSeconds),
            required: formatHours(week.requiredSeconds),
            defaultValue: '{{range}} · {{reported}} of {{required}} hrs reported.',
          })}
        </Typography.Text>
        {resubmit && week.rejection?.reason && (
          <Alert
            type="error"
            message={t('submit.modal.asked', {
              name:
                week.rejection.by ?? t('submit.modal.approver', { defaultValue: 'Your approver' }),
              defaultValue: '{{name}} asked:',
            })}
            description={week.rejection.reason}
          />
        )}
        {shortSeconds > 0 && (
          <Alert
            type="warning"
            showIcon
            message={t('submit.modal.shortTitle', {
              short: formatHours(shortSeconds),
              required: formatHours(week.requiredSeconds),
              defaultValue: '{{short}} hrs short of {{required}} required',
            })}
            description={t('submit.modal.shortBody', {
              defaultValue: 'Your approver will see the shortfall. Say why in the note.',
            })}
          />
        )}
        <label htmlFor="timesheet-submit-note">
          {resubmit
            ? t('submit.modal.resubmitNote', {
                defaultValue: 'Tell your approver what you changed (optional)',
              })
            : t('submit.modal.note', { defaultValue: 'Note for your approver (optional)' })}
        </label>
        <Input.TextArea
          id="timesheet-submit-note"
          rows={3}
          maxLength={MAX_NOTE_LENGTH}
          value={note}
          onChange={event => setNote(event.target.value)}
        />
        {error && (
          <Alert
            type="error"
            showIcon
            message={t(error.key, { defaultValue: error.defaultValue })}
          />
        )}
      </div>
    </Modal>
  );
};
