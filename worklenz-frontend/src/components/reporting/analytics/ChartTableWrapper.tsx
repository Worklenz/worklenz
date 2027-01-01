import React from 'react';
import { useTranslation } from 'react-i18next';

interface ChartTableWrapperProps {
  chart: React.ReactNode;
  table: React.ReactNode;
  /** @deprecated No longer rendered; kept optional for call-site compatibility. */
  chartTitle?: string;
  /** Optional footer under the table card, e.g. row count. */
  rowCount?: number;
}

/**
 * Report body layout: the chart panel on top, the table panel below.
 */
export const ChartTableWrapper: React.FC<ChartTableWrapperProps> = ({
  chart,
  table,
  rowCount,
}) => {
  const { t } = useTranslation('reporting-analytics');

  return (
    <div className="wl-report-stack">
      <div className="wl-panel wl-chart-panel" role="img" aria-hidden={false}>
        {chart}
      </div>

      <div className="wl-panel wl-report-table" role="region" aria-live="polite">
        {table}
      </div>

      {typeof rowCount === 'number' ? (
        <p className="wl-report-note">
          {t('showingRowCount', {
            defaultValue: 'Showing {{count}} rows',
            count: rowCount,
          })}
        </p>
      ) : null}
    </div>
  );
};
