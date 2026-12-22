import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  setSelectedTaskId,
  setShowTaskDrawer,
  setTargetDrawerTab,
  TaskDrawerTabKey,
} from '@/features/task-drawer/task-drawer.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';

export interface UseTaskDrawerDeepLinkOptions {
  taskId: string;
  isInitialized: boolean;
}

export const useTaskDrawerDeepLink = ({
  taskId,
  isInitialized,
}: UseTaskDrawerDeepLinkOptions): void => {
  const dispatch = useAppDispatch();
  const [searchParams] = useSearchParams();

  // Effect for handling task drawer opening from URL params
  useEffect(() => {
    if (taskId && isInitialized) {
      dispatch(setSelectedTaskId(taskId));
      dispatch(setShowTaskDrawer(true));

      // Apply drawer tab deep-link when the task id changes (e.g. drawer_tab=timeLog).
      // Do not depend on searchParams broadly — that would re-force the tab on unrelated URL updates.
      const drawerTab = searchParams.get('drawer_tab');
      if (drawerTab === 'info' || drawerTab === 'timeLog' || drawerTab === 'activityLog') {
        dispatch(setTargetDrawerTab(drawerTab as TaskDrawerTabKey));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally omit searchParams
  }, [dispatch, taskId, isInitialized]);
};
