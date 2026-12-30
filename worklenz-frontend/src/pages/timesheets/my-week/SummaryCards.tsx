import { Card, Typography, theme } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { formatHours } from '@/features/timesheets/format-hours';
import type { IMyTimesheetWeek } from '@/types/timesheets/timesheets.types';

interface SummaryCardsProps {
  week: Pick<
    IMyTimesheetWeek,
    'requiredSeconds' | 'reportedSeconds' | 'availableSeconds' | 'loggedSeconds' | 'leaveSeconds' | 'requiredBreakdown'
  >;
}

interface StatProps {
  title: string;
  seconds: number;
  detail: string;
  color?: string;
}

const Stat = ({ title, seconds, detail, color }: StatProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  return (
    <Card size="small" role="group" aria-label={title}>
      <Typography.Text type="secondary">{title}</Typography.Text>
      <div style={{ fontSize: token.fontSizeHeading2, fontWeight: 600, color: color ?? token.colorText }}>
        {formatHours(seconds)}{' '}
        <span style={{ fontSize: token.fontSize, fontWeight: 400, color: token.colorTextSecondary }}>
          {t('summary.hrs', { defaultValue: 'hrs' })}
        </span>
      </div>
      <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
        {detail}
      </Typography.Text>
    </Card>
  );
};

export const SummaryCards = ({ week }: SummaryCardsProps) => {
  const { t } = useTranslation('timesheets');
  const { token } = theme.useToken();
  const required = formatHours(week.requiredSeconds);

  const availableDetail =
    week.availableSeconds > 0
      ? t('summary.availableRemaining', { hours: required, defaultValue: 'Remaining to reach {{hours}} hrs' })
      : week.availableSeconds === 0
        ? t('summary.availableReached', { hours: required, defaultValue: '{{hours}} hrs reached' })
        : t('summary.availableOver', {
            hours: formatHours(-week.availableSeconds),
            defaultValue: '{{hours}} hrs over the target',
          });
  const availableColor =
    week.availableSeconds < 0 ? token.colorError : week.availableSeconds === 0 ? token.colorSuccess : undefined;

  const reportedDetail =
    week.leaveSeconds > 0
      ? t('summary.workedPlusLeave', {
          worked: formatHours(week.loggedSeconds),
          leave: formatHours(week.leaveSeconds),
          defaultValue: '{{worked}} worked + {{leave}} leave',
        })
      : t('summary.worked', { worked: formatHours(week.loggedSeconds), defaultValue: '{{worked}} worked' });

  // "40 − 8 leave − 8 holiday". Left out when it does not add up to Required, as for an approved week
  // that was approved under another setting.
  const { baseSeconds, holidaySeconds, leaveSeconds } = week.requiredBreakdown;
  const deductions = [
    leaveSeconds > 0 &&
      t('summary.requiredLeave', { hours: formatHours(leaveSeconds), defaultValue: '{{hours}} leave' }),
    holidaySeconds > 0 &&
      t('summary.requiredHoliday', { hours: formatHours(holidaySeconds), defaultValue: '{{hours}} holiday' }),
  ].filter(Boolean);
  const requiredDetail =
    deductions.length > 0 && baseSeconds - holidaySeconds - leaveSeconds === week.requiredSeconds
      ? [formatHours(baseSeconds), ...deductions].join(' − ')
      : t('summary.requiredDefault', { defaultValue: 'Working hours in the week' });

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
      <Stat
        title={t('summary.available', { defaultValue: 'Available time' })}
        seconds={week.availableSeconds}
        detail={availableDetail}
        color={availableColor}
      />
      <Stat title={t('summary.reported', { defaultValue: 'Reported time' })} seconds={week.reportedSeconds} detail={reportedDetail} />
      <Stat title={t('summary.required', { defaultValue: 'Required time' })} seconds={week.requiredSeconds} detail={requiredDetail} />
    </div>
  );
};
