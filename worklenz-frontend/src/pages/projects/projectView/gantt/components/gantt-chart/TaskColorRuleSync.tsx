import React, { memo, useLayoutEffect, useRef } from 'react';
import { useAppSelector } from '@/hooks/useAppSelector';
import { selectEffectiveTaskColor } from '@/features/roadmap/roadmap-layout-preview-slice';
import { useRoadmapTabId } from '@/features/roadmap/roadmap-tab-context';

/**
 * Mirrors the Roadmap tab's task colour rule (unsaved preview, else saved rule) onto its parent element as
 * `data-task-color-rule`. Each task bar carries all four candidate fills as CSS variables
 * and gantt-styles.css picks one from that attribute, so changing the rule restyles the
 * bars in the browser without re-rendering any of them (500 tasks stay well under 300 ms).
 * Subscribing here, not in GanttChart, also keeps the chart itself from re-rendering.
 */
const TaskColorRuleSync: React.FC<{ projectId?: string; tabId?: string }> = memo(
  ({ projectId, tabId: tabIdProp }) => {
    const contextTabId = useRoadmapTabId();
    const tabId = tabIdProp ?? contextTabId;
    const rule = useAppSelector(state => selectEffectiveTaskColor(state, projectId || '', tabId));
    const anchorRef = useRef<HTMLSpanElement>(null);

    useLayoutEffect(() => {
      anchorRef.current?.parentElement?.setAttribute('data-task-color-rule', rule);
    }, [rule]);

    return <span ref={anchorRef} hidden aria-hidden="true" />;
  }
);
TaskColorRuleSync.displayName = 'TaskColorRuleSync';

export default TaskColorRuleSync;
