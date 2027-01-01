import React from 'react';
import { MetricCalcHint } from './MetricCalcHint';

export interface AnalyticsKpiTile {
  key: string;
  label: string;
  /** Pass a list to show one line for each currency. */
  value: React.ReactNode | string[];
  sub?: React.ReactNode;
  /** Color of the small dot before the label. The number itself stays neutral. */
  tone?: string;
  /** How the number is calculated. */
  tooltip: string;
}

interface AnalyticsKpiTilesProps {
  tiles: AnalyticsKpiTile[];
}

/** The row of key numbers at the top of every advanced report. */
export const AnalyticsKpiTiles: React.FC<AnalyticsKpiTilesProps> = ({ tiles }) => (
  <div className="wl-stats wl-kpis">
    {tiles.map(tile => (
      <div key={tile.key} className="wl-stat">
        <div
          className="wl-stat-label"
          style={{ '--wl-stat-accent': tile.tone } as React.CSSProperties}
        >
          <span>{tile.label}</span>
          <MetricCalcHint title={tile.tooltip} />
        </div>
        <div className="wl-stat-value">
          {Array.isArray(tile.value)
            ? tile.value.map(line => <div key={String(line)}>{line}</div>)
            : tile.value}
        </div>
        {tile.sub ? <div className="wl-stat-sub">{tile.sub}</div> : null}
      </div>
    ))}
  </div>
);
