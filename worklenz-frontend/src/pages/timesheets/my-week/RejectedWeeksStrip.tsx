import { Alert, Button } from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { formatWeekLabel } from '@/features/timesheets/week-label';
import type { IRejectedWeek } from '@/types/timesheets/timesheets.types';

interface RejectedWeeksStripProps {
  /** Rejected weeks other than the one on screen. */
  weeks: IRejectedWeek[];
  onOpen: (weekStart: string) => void;
}

export const RejectedWeeksStrip = ({ weeks, onOpen }: RejectedWeeksStripProps) => {
  const { t } = useTranslation('timesheets');
  if (weeks.length === 0) return null;

  return (
    <Alert
      type="error"
      showIcon
      message={t('strip.title', { count: weeks.length, defaultValue: '{{count}} rejected weeks need your attention' })}
      description={
        <ul className="flex flex-col gap-2" style={{ margin: 0, padding: 0, listStyle: 'none' }}>
          {weeks.map(week => (
            <li key={week.weekStart} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                {formatWeekLabel(week.weekStart, week.weekEnd)}
                {week.by ? ` · ${t('strip.by', { name: week.by, defaultValue: 'rejected by {{name}}' })}` : ''}
              </span>
              <Button size="small" danger onClick={() => onOpen(week.weekStart)}>
                {t('strip.open', {
                  date: dayjs(`${week.weekStart}T00:00:00`).format('D MMM'),
                  defaultValue: 'Open {{date}}',
                })}
              </Button>
            </li>
          ))}
        </ul>
      }
    />
  );
};
