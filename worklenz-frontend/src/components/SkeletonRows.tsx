import React from 'react';

interface SkeletonRowsProps {
  rows?: number;
}

/** Widths repeat, so the rows look like real text of different lengths. */
const ROW_WIDTHS = ['62%', '48%', '71%', '55%', '66%'];

/** Quiet placeholder rows for a list that is still loading. */
export const SkeletonRows: React.FC<SkeletonRowsProps> = ({ rows = 4 }) => (
  <div className="wl-skeleton-rows" role="status" aria-busy="true">
    {Array.from({ length: rows }, (_, index) => (
      <div key={index} className="wl-skeleton-row">
        <span className="wl-skeleton" style={{ width: 14, flex: 'none' }} />
        <span className="wl-skeleton" style={{ width: ROW_WIDTHS[index % ROW_WIDTHS.length] }} />
        <span className="wl-skeleton" style={{ width: 44, marginInlineStart: 'auto' }} />
      </div>
    ))}
  </div>
);
