import React from 'react';
import { Tooltip } from '@/shared/antd-imports';
import { CHART_COLORS } from '@/utils/chart-palette';
import type { TimeInStatusIssueSegment } from '@/types/reporting/analytics-time-in-status.types';

interface TisMiniBarProps {
  segments: TimeInStatusIssueSegment[];
  totalDays: number;
  isOutlier?: boolean;
}

function hex(color: string | null): string {
  if (!color) return CHART_COLORS.actual;
  return color.startsWith('#') ? color : `#${color}`;
}

export const TisMiniBar: React.FC<TisMiniBarProps> = ({
  segments,
  totalDays,
}) => {
  const max = Math.max(totalDays, 0.01);

  return (
    <Tooltip
      title={
        <div>
          {segments.map(s => (
            <div key={s.status_id}>
              {s.status_name}: {s.days}
              {s.is_live ? ' *' : ''}
              {s.is_outlier ? ' !' : ''}
            </div>
          ))}
        </div>
      }
    >
      <div
        role="img"
        aria-label={`Total ${totalDays} days`}
        style={{
          display: 'flex',
          width: '100%',
          minWidth: 80,
          height: 6,
          borderRadius: 3,
          overflow: 'hidden',
          background: 'var(--wl-active)',
        }}
      >
        {segments.map(seg => (
          <div
            key={seg.status_id}
            style={{
              width: `${(seg.days / max) * 100}%`,
              background: seg.is_outlier ? CHART_COLORS.bad : hex(seg.color),
              minWidth: seg.days > 0 ? 2 : 0,
            }}
          />
        ))}
      </div>
    </Tooltip>
  );
};
