import { useCallback, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  fetchProjectData,
  setProjectData,
  setProjectId as setDrawerProjectId,
} from '@/features/project/project-drawer.slice';
import {
  openProjectSettingsModal,
  setActiveSettingsSection,
} from '@/features/project/project-settings-modal.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';

export interface UseProjectSettingsModalParams {
  projectId: string | undefined;
  selectedProject: IProjectViewModel | null;
}

export const useProjectSettingsModal = ({
  projectId,
  selectedProject,
}: UseProjectSettingsModalParams) => {
  const dispatch = useAppDispatch();
  const [searchParams, setSearchParams] = useSearchParams();

  const handleOpenProjectSettings = useCallback(() => {
    if (!selectedProject?.id) return;
    dispatch(setDrawerProjectId(selectedProject.id));
    dispatch(fetchProjectData(selectedProject.id))
      .unwrap()
      .catch(() => dispatch(setProjectData(selectedProject)))
      .finally(() => dispatch(openProjectSettingsModal()));
  }, [dispatch, selectedProject]);

  // Open the project settings modal on arrival when asked to via `open_settings=1`
  // (e.g. "Customize before creating" from a route that doesn't mount
  // <ProjectSettingsModal/> itself, like the navbar's global QuickActionButton).
  // Reuses the project data this page already fetched, mirroring the same
  // fallback ProjectViewHeader.tsx's own "Settings" button uses on a fetch
  // failure, instead of firing a second fetch for data already in hand.
  useEffect(() => {
    if (!projectId || searchParams.get('open_settings') !== '1') return;
    if (!selectedProject || selectedProject.id !== projectId) return;

    dispatch(setDrawerProjectId(projectId));
    dispatch(setProjectData(selectedProject));
    // Optional deep link to a section, e.g. coming back from the GitHub install.
    if (searchParams.get('settings_section') === 'integrations') {
      dispatch(setActiveSettingsSection('integrations'));
    }
    dispatch(openProjectSettingsModal());

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('open_settings');
    nextParams.delete('settings_section');
    setSearchParams(nextParams, { replace: true });
  }, [projectId, searchParams, selectedProject, dispatch, setSearchParams]);

  return handleOpenProjectSettings;
};
