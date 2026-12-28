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
  auto_approved: 'Approved automatically',
  approver_added: 'Approver added',
  approver_removed: 'Approver removed',
  logs_deleted: 'Time entries deleted',
};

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
                {t(`history.actions.${event.action}`, { defaultValue: ACTIONS[event.action] ?? event.action })}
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
