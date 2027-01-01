import React from 'react';
import { Tooltip } from '@/shared/antd-imports';

interface TaskSplitPart {
  percent: number;
  label: string;
}

interface TaskSplitBarProps {
  done: TaskSplitPart;
  doing: TaskSplitPart;
  todo: TaskSplitPart;
}

/** Thin bar for a table cell: how much of the work is done, in progress and not started. */
export const TaskSplitBar: React.FC<TaskSplitBarProps> = ({ done, doing, todo }) => {
  const parts = [done, doing, todo];
  const summary = parts.map(part => `${part.label}: ${part.percent}%`);

  return (
    <Tooltip
      title={
        <>
          {summary.map(line => (
            <div key={line}>{line}</div>
          ))}
        </>
      }
    >
      <div className="wl-split" role="img" aria-label={summary.join(', ')}>
        <span className="wl-split-bar">
          <i className="wl-split-done" style={{ width: `${done.percent}%` }} />
          <i className="wl-split-doing" style={{ width: `${doing.percent}%` }} />
        </span>
        <span className="wl-split-value">{done.percent}%</span>
      </div>
    </Tooltip>
  );
};
