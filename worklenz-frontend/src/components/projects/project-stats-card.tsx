import { CSSProperties, ReactNode } from 'react';
import { InfoCircleOutlined, Skeleton, Tooltip } from '@/shared/antd-imports';

type InsightCardProps = {
  /** Color of the small dot next to the title. */
  accent?: string;
  title: string;
  tooltip?: string;
  children: ReactNode;
  loading?: boolean;
};

const ProjectStatsCard = ({ accent, title, tooltip, children, loading }: InsightCardProps) => {
  return (
    <div className="wl-stat" style={{ '--wl-stat-accent': accent } as CSSProperties}>
      <div className="wl-stat-label">
        <span>{title}</span>
        {tooltip && (
          <Tooltip title={tooltip}>
            <InfoCircleOutlined className="wl-info" />
          </Tooltip>
        )}
      </div>
      <div className="wl-stat-value">
        {loading ? (
          <Skeleton.Input active size="small" style={{ width: 64, minWidth: 64, height: 20 }} />
        ) : (
          children
        )}
      </div>
    </div>
  );
};

export default ProjectStatsCard;
