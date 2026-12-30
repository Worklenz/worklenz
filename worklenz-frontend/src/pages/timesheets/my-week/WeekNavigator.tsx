import { LeftOutlined, RightOutlined, Button, Typography, theme } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { formatWeekLabel } from '@/features/timesheets/week-label';
import type { ITimesheetWindow } from '@/types/timesheets/timesheets.types';

interface WeekNavigatorProps {
  weekStart: string;
  weekEnd: string;
  /** The API window. `previous` and `next` are null at the edges, which disables the buttons. */
  window: ITimesheetWindow;
  /** True while another week is loading, so a second click cannot race the first. */
  busy?: boolean;
  onSelectWeek: (weekStart: string) => void;
}

export const WeekNavigator = ({ weekStart, weekEnd, window: weekWindow, busy = false, onSelectWeek }: WeekNavigatorProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const isCurrentWeek = weekStart === weekWindow.currentWeekStart;
  const label = formatWeekLabel(weekStart, weekEnd);

  return (
    <nav
      aria-label={t('weekNavigator.ariaLabel', { defaultValue: 'Week navigation' })}
      className="flex flex-wrap items-center gap-2"
    >
      <Button
        size="small"
        icon={<LeftOutlined />}
        aria-label={t('weekNavigator.previous', { defaultValue: 'Previous week' })}
        disabled={weekWindow.previous === null || busy}
        onClick={() => weekWindow.previous && onSelectWeek(weekWindow.previous)}
      />
      <Button size="small" disabled={isCurrentWeek || busy} onClick={() => onSelectWeek(weekWindow.currentWeekStart)}>
        {t('weekNavigator.thisWeek', { defaultValue: 'This week' })}
      </Button>
      <Button
        size="small"
        icon={<RightOutlined />}
        aria-label={t('weekNavigator.next', { defaultValue: 'Next week' })}
        disabled={weekWindow.next === null || busy}
        onClick={() => weekWindow.next && onSelectWeek(weekWindow.next)}
      />
      <Typography.Text strong aria-live="polite" style={{ color: token.colorText, fontSize: token.fontSize }}>
        {label}
      </Typography.Text>
    </nav>
  );
};
