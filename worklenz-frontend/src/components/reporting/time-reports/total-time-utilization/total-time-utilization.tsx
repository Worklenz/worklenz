import {
  Card,
  Flex,
  Progress,
  Tooltip,
  Button,
  Skeleton,
  EyeOutlined,
  EyeInvisibleOutlined,
  Modal,
  Typography,
} from '@/shared/antd-imports';
import React, { useMemo, useEffect, useState } from 'react';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useTranslation } from 'react-i18next';
import { IRPTTimeTotals } from '@/types/reporting/reporting.types';
import { formatUtilizationRange } from '../sheets/utilization-display';

interface TotalTimeUtilizationProps {
  totals: IRPTTimeTotals;
  dateRange?: string[];
  // When false, visibility is controlled entirely by the parent (e.g. a
  // report settings modal) — the inline "Hide/Show Utilization" button is
  // hidden and the cards are always rendered. Defaults to true so existing
  // callers keep their own toggle unchanged.
  showToggleButton?: boolean;
  // While true, shows skeleton placeholders instead of `totals` — without
  // this, the cards render "0h" / "0%" for a moment before the real numbers
  // arrive, which reads as a bug rather than a loading state.
  loading?: boolean;
}

const TotalTimeUtilization: React.FC<TotalTimeUtilizationProps> = ({
  totals,
  showToggleButton = true,
  loading = false,
}) => {
  const { t } = useTranslation('time-report');
  const isDark = useAppSelector(state => state.themeReducer.mode) === 'dark';
  // The backend reads the organization's thresholds and labels members with them.
  const utilizationMinThreshold = totals.utilization_thresholds?.min ?? 90;
  const utilizationMaxThreshold = totals.utilization_thresholds?.max ?? 110;
  const [isVisible, setIsVisible] = useState(() => {
    if (!showToggleButton) return true;
    const stored = localStorage.getItem('totalTimeUtilizationVisible');
    return stored !== null ? stored === 'true' : true;
  });
  const [isCapacityOpen, setIsCapacityOpen] = useState(false);

  useEffect(() => {
    if (showToggleButton) {
      localStorage.setItem('totalTimeUtilizationVisible', String(isVisible));
    }
  }, [isVisible, showToggleButton]);

  const toggleVisibility = () => {
    setIsVisible(prev => !prev);
  };

  const utilizationData = useMemo(() => {
    const timeLogged = parseFloat(totals.total_time_logs || '0');
    const estimatedHours = parseFloat(totals.total_estimated_hours || '0');
    // Time that falls inside the capacity period; today is excluded from both.
    const comparedHours = parseFloat(totals.utilization_time_logs ?? totals.total_time_logs ?? '0');
    const utilizationPercent = parseFloat(totals.total_utilization || '0');

    // The backend judges the unrounded ratio; the fallback covers a response without it.
    // Time logged against no expected capacity is over target, not under it.
    const status =
      totals.utilization_state ??
      (estimatedHours <= 0 && comparedHours > 0
        ? 'over'
        : utilizationPercent < utilizationMinThreshold
          ? 'under'
          : utilizationPercent > utilizationMaxThreshold
            ? 'over'
            : 'optimal');
    const statusConfigs = {
      under: {
        color: '#faad14',
        text: formatUtilizationRange(t, 'under', utilizationMinThreshold, utilizationMaxThreshold),
      },
      optimal: {
        color: '#52c41a',
        text: formatUtilizationRange(t, 'optimal', utilizationMinThreshold, utilizationMaxThreshold),
      },
      over: {
        color: '#ff4d4f',
        text: formatUtilizationRange(t, 'over', utilizationMinThreshold, utilizationMaxThreshold),
      },
    };

    const config = statusConfigs[status];
    return {
      timeLogged,
      comparedHours,
      estimatedHours,
      utilizationPercent,
      status,
      statusColor: config.color,
      statusText: config.text,
    };
  }, [totals, t, utilizationMinThreshold, utilizationMaxThreshold]);

  const colors = useMemo(
    () => ({
      card: {
        bg: isDark ? '#1f1f1f' : '#fff',
        border: isDark ? '#303030' : '#f0f0f0',
        shadow: isDark ? '0 2px 8px rgba(0,0,0,0.3)' : '0 2px 8px rgba(0,0,0,0.06)',
      },
      text: {
        primary: isDark ? '#fff' : '#262626',
        secondary: isDark ? '#bfbfbf' : '#8c8c8c',
        tertiary: isDark ? '#8c8c8c' : '#595959',
      },
      progress: isDark ? '#262626' : '#f5f5f5',
      variance: {
        bgPos: isDark ? '#0f1b0f' : '#f6ffed',
        bgNeg: isDark ? '#1f0f0f' : '#fff2f0',
        colPos: isDark ? '#73d13d' : '#389e0d',
        colNeg: isDark ? '#ff7875' : '#a8071a',
      },
    }),
    [isDark]
  );

  const cardStyle = {
    borderRadius: '8px',
    flex: '1 1 220px',
    minWidth: 220,
    boxShadow: colors.card.shadow,
    border: `1px solid ${colors.card.border}`,
    backgroundColor: colors.card.bg,
    transition: 'all 0.3s',
  };

  const MetricCard = ({
    title,
    value,
    valueColor,
    subtitle,
    extra,
  }: {
    title: React.ReactNode;
    value: React.ReactNode;
    valueColor?: string;
    subtitle: React.ReactNode;
    extra?: React.ReactNode;
  }) => (
    <Card style={cardStyle} styles={{ body: { padding: '20px' } }}>
      <Flex
        justify="space-between"
        align="center"
        wrap="wrap"
        gap={8}
        style={{ marginBottom: '4px' }}
      >
        <div style={{ fontSize: 12, color: colors.text.secondary, fontWeight: 500 }}>{title}</div>
        {extra}
      </Flex>
      <div
        style={{
          fontSize: 28,
          fontWeight: 700,
          color: valueColor || colors.text.primary,
          lineHeight: 1,
        }}
      >
        {value}
      </div>
      <div style={{ fontSize: 11, color: colors.text.tertiary, marginTop: '2px' }}>
        {subtitle}
      </div>
    </Card>
  );

  const SkeletonCard = ({ wide }: { wide?: boolean }) => (
    <Card
      style={wide ? { ...cardStyle, flex: '2 1 220px', minWidth: 220 } : cardStyle}
      styles={{ body: { padding: '20px' } }}
    >
      <Skeleton active title={false} paragraph={{ rows: 3, width: ['40%', '60%', '80%'] }} />
    </Card>
  );

  const isOver = utilizationData.comparedHours > utilizationData.estimatedHours;
  const variance = (utilizationData.comparedHours - utilizationData.estimatedHours).toFixed(1);

  return (
    <div style={{ marginBottom: '16px' }}>
      {showToggleButton && (
        <Flex justify="flex-end" style={{ marginBottom: '8px' }}>
          <Button
            type="text"
            size="small"
            icon={isVisible ? <EyeInvisibleOutlined /> : <EyeOutlined />}
            onClick={toggleVisibility}
            style={{ fontSize: '12px', color: colors.text.secondary }}
          >
            {isVisible
              ? t('hideUtilization', { defaultValue: 'Hide Utilization' })
              : t('showUtilization', { defaultValue: 'Show Utilization' })}
          </Button>
        </Flex>
      )}

      {isVisible && loading && (
        <Flex gap={16} wrap="wrap">
          <SkeletonCard />
          <SkeletonCard />
          <SkeletonCard wide />
          <SkeletonCard />
        </Flex>
      )}

      {isVisible && !loading && (
        <Flex gap={16} wrap="wrap">
          <MetricCard
            title={t('totalTimeLogged')}
            value={`${totals.total_time_logs}h`}
            subtitle={t('acrossAllTeamMembers')}
          />

          <MetricCard
            title={t('expectedCapacity')}
            value={`${utilizationData.estimatedHours.toFixed(1)}h`}
            subtitle={t('basedOnWorkingSchedule')}
            extra={totals.capacity_breakdown?.length ? (
              <Button type="link" size="small" onClick={() => setIsCapacityOpen(true)}>
                {t('capacityBreakdownAction', { defaultValue: 'View breakdown' })}
              </Button>
            ) : undefined}
          />

          <Card
            style={{
              ...cardStyle,
              flex: '2 1 220px',
              minWidth: 220,
              borderColor: utilizationData.statusColor,
              borderWidth: '2px',
            }}
            styles={{ body: { padding: '20px' } }}
          >
            <Flex justify="space-between" align="center" style={{ marginBottom: '8px' }}>
              <div style={{ fontSize: 12, color: colors.text.secondary, fontWeight: 500 }}>
                {t('teamUtilization')}
              </div>
              <Tooltip title={`${utilizationData.statusText} (${t('targetRange')})`}>
                <div
                  style={{
                    fontSize: 10,
                    color: utilizationData.statusColor,
                    fontWeight: 600,
                    backgroundColor: `${utilizationData.statusColor}${isDark ? '20' : '15'}`,
                    padding: '2px 6px',
                    borderRadius: '4px',
                    textTransform: 'uppercase',
                  }}
                >
                  {utilizationData.statusText}
                </div>
              </Tooltip>
            </Flex>
            <Flex align="center" gap={16} wrap="wrap">
              <div
                style={{
                  fontSize: 28,
                  fontWeight: 700,
                  color: utilizationData.statusColor,
                  lineHeight: 1,
                  flexShrink: 0,
                }}
              >
                {totals.total_utilization === '100+'
                  ? t('noExpectedCapacity', { defaultValue: 'No expected capacity' })
                  : `${utilizationData.utilizationPercent}%`}
              </div>
              <div style={{ flex: '1 1 180px', minWidth: 0 }}>
                <Progress
                  percent={Math.min(utilizationData.utilizationPercent, 150)}
                  strokeColor={{
                    '0%': utilizationData.statusColor,
                    '100%': utilizationData.statusColor,
                  }}
                  trailColor={colors.progress}
                  strokeWidth={6}
                  showInfo={false}
                  style={{ marginBottom: '4px' }}
                />
                <Flex
                  justify="space-between"
                  style={{ fontSize: 10, color: colors.text.secondary }}
                >
                  <span>0%</span>
                  <span style={{ color: '#52c41a' }}>
                    {utilizationMinThreshold}% - {utilizationMaxThreshold}%
                  </span>
                  <span>150%+</span>
                </Flex>
              </div>
            </Flex>
          </Card>

          <MetricCard
            title={t('variance')}
            value={`${isOver ? '+' : ''}${variance}h`}
            valueColor={utilizationData.statusColor}
            subtitle={t('comparedWithCapacity', { defaultValue: 'Compared with expected capacity' })}
            extra={
              <span
                style={{
                  padding: '4px 8px',
                  borderRadius: '4px',
                  backgroundColor: `${utilizationData.statusColor}${isDark ? '20' : '15'}`,
                  fontSize: 10,
                  color: utilizationData.statusColor,
                  fontWeight: 500,
                  whiteSpace: 'normal',
                }}
              >
                {utilizationData.status === 'over'
                  ? t('considerWorkloadRedistribution', {
                      defaultValue: 'Consider workload redistribution',
                    })
                  : utilizationData.status === 'optimal'
                    ? t('withinTargetCapacity', { defaultValue: 'Within target capacity' })
                    : t('belowTargetCapacity', { defaultValue: 'Below target capacity' })}
              </span>
            }
          />
        </Flex>
      )}
      {isVisible && !loading && totals.generated_at && (
        <Flex vertical gap={4} style={{ marginTop: 8, fontSize: 11, color: colors.text.tertiary }}>
          {totals.capacity_through !== undefined && (
            <span>
              {totals.capacity_through
                ? t('capacityThrough', {
                    defaultValue: 'Capacity counted through {{date}}. Full period: {{hours}} h.',
                    date: totals.capacity_through,
                    hours: totals.full_period_capacity_hours ?? '0',
                  })
                : t('capacityNotStarted', {
                    defaultValue: 'This period has not started. Full period capacity: {{hours}} h.',
                    hours: totals.full_period_capacity_hours ?? '0',
                  })}
            </span>
          )}
          <span>
            {t('reportGeneratedAt', {
              defaultValue: 'Generated {{time}}',
              time: new Date(totals.generated_at).toLocaleString(),
            })}
            {totals.resolved_range &&
              ` · ${totals.resolved_range.from} – ${totals.resolved_range.to} · ${totals.resolved_range.timezone}`}
          </span>
          {!!totals.changed_entries && (
            <span role="status" style={{ color: '#faad14' }}>
              {t('periodChangedNotice', {
                defaultValue: 'Time entries added or edited for this period since you last viewed it: {{entries}}',
                entries: totals.changed_entries,
              })}
            </span>
          )}
        </Flex>
      )}
      <Modal
        title={t('capacityBreakdownTitle', { defaultValue: 'Expected capacity breakdown' })}
        open={isCapacityOpen && !loading}
        onCancel={() => setIsCapacityOpen(false)}
        footer={null}
        width={560}
      >
        <Typography.Paragraph type="secondary">
          {t('capacityBreakdownDescription', { defaultValue: 'Capacity is based on each team’s working schedule, excluding holidays and time off in the selected period.' })}
        </Typography.Paragraph>
        <Flex vertical gap={16}>
          {totals.capacity_breakdown?.map(group => (
            <Card key={group.team_id} size="small" title={group.team_name || t('capacityBreakdownTeam', { defaultValue: 'Team' })}>
              <Typography.Paragraph type="secondary">
                {t('capacityBreakdownWorkingDays', {
                  defaultValue: 'Scheduled working days: {{scheduled}} − holidays on working days: {{holidays}} = working days after holidays: {{days}}',
                  scheduled: formatCapacity(group.scheduled_working_days),
                  holidays: formatCapacity(group.holiday_working_days),
                  days: formatCapacity(group.working_days),
                })}
              </Typography.Paragraph>
              <Typography.Paragraph>
                {t('capacityBreakdownFormula', {
                  defaultValue: 'Working days: {{days}} × hours per day: {{hours}} × members: {{members}} = {{baseline}} hours',
                  days: formatCapacity(group.working_days), hours: formatCapacity(group.hours_per_day),
                  members: group.member_count, baseline: formatCapacity(group.capacity_before_time_off),
                })}
              </Typography.Paragraph>
              <Flex justify="space-between" gap={12} wrap="wrap">
                <Typography.Text type="secondary">{t('capacityBreakdownTimeOff', { defaultValue: 'Time off deducted' })}</Typography.Text>
                <Typography.Text>{t('capacityBreakdownDeductionHours', { defaultValue: '−{{hours}} h', hours: formatCapacity(group.time_off_hours) })}</Typography.Text>
              </Flex>
              <Flex justify="space-between" gap={12} wrap="wrap">
                <Typography.Text strong>{t('capacityBreakdownTeamTotal', { defaultValue: 'Team capacity' })}</Typography.Text>
                <Typography.Text strong>{t('capacityBreakdownHours', { defaultValue: '{{hours}} h', hours: formatCapacity(group.total_capacity) })}</Typography.Text>
              </Flex>
            </Card>
          ))}
          <Flex justify="space-between" gap={12} wrap="wrap">
            <Typography.Text strong>{t('capacityBreakdownTotal', { defaultValue: 'Total expected capacity' })}</Typography.Text>
            <Typography.Text strong>{t('capacityBreakdownHours', { defaultValue: '{{hours}} h', hours: formatCapacity(utilizationData.estimatedHours) })}</Typography.Text>
          </Flex>
        </Flex>
      </Modal>
    </div>
  );
};

const formatCapacity = (value: number): string =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);

export default TotalTimeUtilization;
