import { InfoCircleOutlined, Tooltip } from '@/shared/antd-imports';

interface FinanceKpiCardProps {
  title: string;
  value: string;
  /** Small dot next to the title. The number itself stays neutral. */
  accent?: string;
  /** Only for a number that needs attention, such as a loss. */
  isBad?: boolean;
  loading?: boolean;
  tooltip?: string;
}

export const FinanceKpiCard = ({
  title,
  value,
  accent,
  isBad = false,
  loading = false,
  tooltip,
}: FinanceKpiCardProps) => (
  <div className="wl-stat" aria-busy={loading}>
    <div
      className="wl-stat-label"
      style={accent ? ({ '--wl-stat-accent': accent } as React.CSSProperties) : undefined}
    >
      <span>{title}</span>
      {tooltip && (
        <Tooltip title={tooltip}>
          <InfoCircleOutlined className="wl-help-icon" />
        </Tooltip>
      )}
    </div>
    <div className="wl-stat-value" style={isBad ? { color: 'var(--wl-danger)' } : undefined}>
      {loading ? <span className="wl-skeleton wl-stat-skeleton" /> : value}
    </div>
  </div>
);
