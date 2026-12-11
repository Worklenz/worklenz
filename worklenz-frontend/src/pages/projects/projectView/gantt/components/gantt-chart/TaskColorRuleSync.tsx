import React, { memo, useLayoutEffect, useRef } from 'react';
import { useAppSelector } from '@/hooks/useAppSelector';
import { getRoadmapTabKey, selectPreviewTaskColor } from '@/features/roadmap/roadmap-layout-preview-slice';

/**
 * Mirrors the Roadmap tab's task colour rule onto its parent element as
 * `data-task-color-rule`. Each task bar carries all four candidate fills as CSS variables
 * and gantt-styles.css picks one from that attribute, so changing the rule restyles the
 * bars in the browser without re-rendering any of them (500 tasks stay well under 300 ms).
 * Subscribing here, not in GanttChart, also keeps the chart itself from re-rendering.
 */
const TaskColorRuleSync: React.FC<{ projectId?: string; tabId?: string }> = memo(
  ({ projectId, tabId }) => {
    const rule = useAppSelector(state =>
      selectPreviewTaskColor(state, getRoadmapTabKey(projectId || '', tabId))
    );
    const anchorRef = useRef<HTMLSpanElement>(null);

    useLayoutEffect(() => {
      anchorRef.current?.parentElement?.setAttribute('data-task-color-rule', rule);
    }, [rule]);

    return <span ref={anchorRef} hidden aria-hidden="true" />;
  }
);
TaskColorRuleSync.displayName = 'TaskColorRuleSync';

export default TaskColorRuleSync;
