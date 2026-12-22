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

  // Keep the applied filters in step with the open tab, including tabs opened from a URL.
  useEffect(() => {
    if (!isInitialized || !projectId) return;
    const viewId = parseSavedViewTabKey(activeTab);
    if (viewId) {
      if (viewId !== activeSavedViewId && savedViews.some(view => view.id === viewId)) {
        dispatch(enterSavedView({ projectId, viewId }));
      }
    } else if (activeSavedViewId) {
      dispatch(exitSavedView({ projectId, refetch: activeTab === 'tasks-list' }));
    }
  }, [activeTab, activeSavedViewId, savedViews, isInitialized, projectId, dispatch]);

  const handleSavedViewDeleted = useCallback(
    (viewId: string) => {
      if (activeTab === toSavedViewTabKey(viewId)) handleTabChange('tasks-list');
    },
    [activeTab, handleTabChange]
  );

  return handleSavedViewDeleted;
};
