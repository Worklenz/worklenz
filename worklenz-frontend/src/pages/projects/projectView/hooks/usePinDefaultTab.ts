import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { projectsApiService } from '@/api/projects/projects.api.service';
import { projectsApi } from '@/api/projects/projects.v1.api.service';
import { setProjectMemberDefaultView } from '@/features/projects/projectsSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { tabItems } from '@/lib/project/project-view-constants';

export interface UsePinDefaultTabParams {
  projectId: string | undefined;
  activeTab: string;
  taskId: string;
  setPinnedTab: (tabKey: string) => void;
}

export const usePinDefaultTab = ({
  projectId,
  activeTab,
  taskId,
  setPinnedTab,
}: UsePinDefaultTabParams) => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();

  // Optimized pin tab function with better error handling
  const pinToDefaultTab = useCallback(
    async (itemKey: string) => {
      if (!itemKey || !projectId) return;

      try {
        const defaultView = itemKey === 'tasks-list' ? 'TASK_LIST' : 'BOARD';
        const res = await projectsApiService.updateDefaultTab({
          project_id: projectId,
          default_view: defaultView,
        });

        if (res.done) {
          // Keep local state and URL in sync immediately after pinning.
          setPinnedTab(itemKey);
          navigate(
            {
              pathname: location.pathname,
              search: new URLSearchParams({
                tab: activeTab,
                pinned_tab: itemKey,
                ...(taskId ? { task: taskId } : {}),
              }).toString(),
            },
            { replace: true }
          );

          tabItems.forEach(item => {
            item.isPinned = item.key === itemKey;
          });

          dispatch(
            setProjectMemberDefaultView({
              projectId,
              defaultView,
            })
          );
          dispatch(projectsApi.util.invalidateTags([{ type: 'Projects', id: 'LIST' }]));
        }
      } catch (error) {
        console.error('Error updating default tab:', error);
      }
    },
    [activeTab, dispatch, location.pathname, navigate, projectId, setPinnedTab, taskId]
  );

  return pinToDefaultTab;
};
