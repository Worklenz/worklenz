import { Card, Timeline, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { formatStamp } from '@/features/timesheets/submit-state';
import type { ITimesheetEvent } from '@/types/timesheets/timesheets.types';

const ACTIONS: Record<string, string> = {
  submitted: 'Submitted',
  resubmitted: 'Resubmitted',
  recalled: 'Recalled',
  approved: 'Approved',
  rejected: 'Rejected',
  reopened: 'Reopened',
  reminded: 'Reminder sent',
  reminded_auto_member: 'Reminder sent (submission deadline passed)',
  reminded_auto_approvers: 'Approvers reminded (approval deadline passed)',
  auto_approved: 'Approved automatically',
  approver_added: 'Approver added',
  approver_removed: 'Approver removed',
  logs_deleted: 'Time entries deleted',
};

/** The label key: an automatic reminder says to whom it went and why. */
const actionKey = (event: ITimesheetEvent): string =>
  event.action === 'reminded' && event.auto
    ? `reminded_auto_${event.recipient ?? 'member'}`
    : event.action;

/** The week's events, newest first. */
export const HistoryTimeline = ({ events }: { events: ITimesheetEvent[] }) => {
  const { t } = useTranslation('timesheets');
  if (events.length === 0) return null;
  const title = t('history.title', { defaultValue: 'History' });

  return (
    <Card size="small" title={title}>
      <Timeline
        aria-label={title}
        items={[...events].reverse().map(event => ({
          key: event.id,
          children: (
            <div>
              <Typography.Text strong>
                {t(`history.actions.${actionKey(event)}`, {
                  defaultValue: ACTIONS[actionKey(event)] ?? event.action,
                })}
              </Typography.Text>
              {event.short && ` ${t('history.short', { defaultValue: '(with hours missing)' })}`}
              {event.actorName ? ` ${t('history.by', { name: event.actorName, defaultValue: 'by {{name}}' })}` : ''}
              <Typography.Text type="secondary"> · {formatStamp(event.at)}</Typography.Text>
              {event.comment && (
                <div>
                  <Typography.Text type="secondary">“{event.comment}”</Typography.Text>
                </div>
              )}
            </div>
          ),
        }))}
      />
    </Card>
  );
};
