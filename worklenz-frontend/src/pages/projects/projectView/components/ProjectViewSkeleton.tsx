import React, { memo } from 'react';
import { Skeleton } from '@/shared/antd-imports';

/** Widths of the grey bars, close to the real header, tabs, filters and columns. */
const TAB_WIDTHS = [58, 44, 52, 60, 36];
const FILTER_WIDTHS = [52, 40, 48, 96, 110];
const COLUMN_WIDTHS = [40, 220, 32, 72, 48, 64, 56];
const GROUP_ROWS = [3, 4, 2];

const Bar: React.FC<{ width: number; height?: number; radius?: number }> = ({
  width,
  height,
  radius,
}) => (
  <span
    className="wl-skeleton"
    style={{ width, height, borderRadius: radius, flexShrink: 0, maxWidth: '100%' }}
  />
);

const SkeletonLine: React.FC<{ widths: number[]; gap?: number }> = ({ widths, gap = 24 }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap, overflow: 'hidden' }}>
    {widths.map((width, index) => (
      <Bar key={index} width={width} />
    ))}
  </div>
);

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  height: 40,
  paddingInline: 16,
  borderBottom: '1px solid var(--wl-line)',
  overflow: 'hidden',
};

const ProjectViewSkeleton: React.FC = memo(() => (
  <div aria-busy="true" style={{ marginBlockEnd: 12, minHeight: '80vh', paddingTop: 24 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, height: 40 }}>
      <Bar width={20} height={20} radius={6} />
      <Skeleton.Input
        active
        size="small"
        style={{ width: 180, minWidth: 180, height: 20, borderRadius: 6 }}
      />
      <Bar width={64} height={20} radius={6} />
    </div>

    <div style={{ padding: '14px 0', borderBottom: '1px solid var(--wl-line)' }}>
      <SkeletonLine widths={TAB_WIDTHS} />
    </div>

    <div style={{ padding: '20px 8px' }}>
      <SkeletonLine widths={FILTER_WIDTHS} />
    </div>

    <div
      style={{
        border: '1px solid var(--wl-line)',
        borderRadius: 8,
        background: 'var(--wl-surface)',
        overflow: 'hidden',
      }}
    >
      <div style={rowStyle}>
        <SkeletonLine widths={COLUMN_WIDTHS} gap={40} />
      </div>
      {GROUP_ROWS.map((rows, groupIndex) => (
        <React.Fragment key={groupIndex}>
          <div style={{ ...rowStyle, borderBottom: 0, marginTop: 8 }}>
            <Bar width={84} height={22} radius={6} />
          </div>
          {Array.from({ length: rows }, (_, rowIndex) => (
            <div key={rowIndex} style={rowStyle}>
              <SkeletonLine widths={COLUMN_WIDTHS} gap={40} />
            </div>
          ))}
        </React.Fragment>
      ))}
    </div>
  </div>
));

ProjectViewSkeleton.displayName = 'ProjectViewSkeleton';

export default ProjectViewSkeleton;
