import React from 'react';
import { useTranslation } from 'react-i18next';
import { IMySummary } from '@/api/tasks/task-time-logs.api.service';
import { formatLoggedDuration } from './time-entries-format';
import '@/pages/time-entries/time-entries.css';

const STAT_DEFS: { key: keyof IMySummary; label: string; color: string }[] = [
  { key: 'today_total', label: 'Today Total', color: 'var(--wl-primary)' },
  { key: 'today_billable', label: 'Today Billable', color: 'var(--ant-color-success)' },
  { key: 'today_non_billable', label: 'Today Non-Billable', color: 'var(--wl-border-strong)' },
  { key: 'week_total', label: 'This Week Total', color: 'var(--wl-primary)' },
  { key: 'week_billable', label: 'Week Billable', color: 'var(--ant-color-success)' },
  { key: 'week_non_billable', label: 'Week Non-Billable', color: 'var(--wl-border-strong)' },
];

interface TimeEntriesSummaryBarProps {
  summary: IMySummary | null;
  loading: boolean;
}

export const TimeEntriesSummaryBar: React.FC<TimeEntriesSummaryBarProps> = ({ summary, loading }) => {
  const { t } = useTranslation('time-entries');
  return (
    <div className="time-entries-stat-cards" style={{ marginBottom: 16 }}>
      {STAT_DEFS.map(stat => (
        <div
          key={stat.key}
          className="wl-stat"
          style={{ '--wl-stat-accent': stat.color } as React.CSSProperties}
        >
          <div className="wl-stat-label">
            {t(`summary.${stat.key}`, { defaultValue: stat.label })}
          </div>
          <div className="wl-stat-value">
            {loading ? '—' : formatLoggedDuration(summary?.[stat.key])}
          </div>
        </div>
      ))}
    </div>
  );
};
