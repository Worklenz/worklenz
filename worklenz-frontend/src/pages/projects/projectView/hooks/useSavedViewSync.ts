import { useCallback, useEffect } from 'react';
import {
  parseSavedViewTabKey,
  toSavedViewTabKey,
} from '@/features/projects/singleProject/saved-views/saved-view-config';
import {
  enterSavedView,
  exitSavedView,
} from '@/features/projects/singleProject/saved-views/saved-views.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_saved_view_apply, evt_saved_view_delete } from '@/shared/worklenz-analytics-events';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';

export interface UseSavedViewSyncParams {
  projectId: string | undefined;
  activeTab: string;
  isInitialized: boolean;
  savedViews: IProjectSavedView[];
  activeSavedViewId: string | null;
  handleTabChange: (key: string) => void;
}

export const useSavedViewSync = ({
  projectId,
  activeTab,
  isInitialized,
  savedViews,
  activeSavedViewId,
  handleTabChange,
}: UseSavedViewSyncParams) => {
  const dispatch = useAppDispatch();
  const { trackMixpanelEvent } = useMixpanelTracking();

  // Keep the applied filters in step with the open tab, including tabs opened from a URL.
  useEffect(() => {
    if (!isInitialized || !projectId) return;
    const viewId = parseSavedViewTabKey(activeTab);
    if (viewId) {
      if (viewId !== activeSavedViewId && savedViews.some(view => view.id === viewId)) {
        // Tracked here rather than on tab click, so views opened from a URL count too.
        void dispatch(enterSavedView({ projectId, viewId }))
          .unwrap()
          .then(applied => {
            if (applied) trackMixpanelEvent(evt_saved_view_apply, { scope: 'project_tasks' });
          });
      }
    } else if (activeSavedViewId) {
      dispatch(exitSavedView({ projectId, refetch: activeTab === 'tasks-list' }));
    }
  }, [
    activeTab,
    activeSavedViewId,
    savedViews,
    isInitialized,
    projectId,
    dispatch,
    trackMixpanelEvent,
  ]);

  const handleSavedViewDeleted = useCallback(
    (viewId: string) => {
      trackMixpanelEvent(evt_saved_view_delete, { scope: 'project_tasks' });
      if (activeTab === toSavedViewTabKey(viewId)) handleTabChange('tasks-list');
    },
    [activeTab, handleTabChange, trackMixpanelEvent]
  );

  return handleSavedViewDeleted;
};
