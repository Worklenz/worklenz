import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  fetchProjectDataUnwrap: vi.fn(),
  fetchProjectData: vi.fn(),
  setDrawerProjectId: vi.fn((id: string) => ({ type: 'projectDrawer/setProjectId', payload: id })),
  setProjectData: vi.fn((project: unknown) => ({
    type: 'projectDrawer/setProjectData',
    payload: project,
  })),
  openProjectSettingsModal: vi.fn(() => ({ type: 'projectSettingsModal/open' })),
  setActiveSettingsSection: vi.fn((section: string) => ({
    type: 'projectSettingsModal/setActiveSettingsSection',
    payload: section,
  })),
}));

vi.mock('@/hooks/useAppDispatch', () => ({
  useAppDispatch: () => mocks.dispatch,
}));

vi.mock('@/features/project/project-drawer.slice', () => ({
  fetchProjectData: mocks.fetchProjectData,
  setProjectId: mocks.setDrawerProjectId,
  setProjectData: mocks.setProjectData,
}));

vi.mock('@/features/project/project-settings-modal.slice', () => ({
  openProjectSettingsModal: mocks.openProjectSettingsModal,
  setActiveSettingsSection: mocks.setActiveSettingsSection,
}));

import { useProjectSettingsModal } from './useProjectSettingsModal';

const LocationProbe = ({ onLocation }: { onLocation: (search: string) => void }) => {
  const location = useLocation();
  React.useEffect(() => {
    onLocation(location.search);
  }, [location.search, onLocation]);
  return null;
};

const makeProject = (id = 'proj-1'): IProjectViewModel => ({
  id,
  name: 'Alpha',
});

describe('useProjectSettingsModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchProjectData.mockImplementation((id: string) => {
      const action = { type: 'project/fetchProjectData', payload: id };
      return action;
    });
    mocks.dispatch.mockImplementation((action: unknown) => {
      if ((action as { type?: string })?.type === 'project/fetchProjectData') {
        return { unwrap: mocks.fetchProjectDataUnwrap };
      }
      return action;
    });
  });

  const renderModalHook = (
    initialUrl: string,
    projectId: string | undefined,
    selectedProject: IProjectViewModel | null
  ) => {
    let latestSearch = '';
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationProbe
          onLocation={search => {
            latestSearch = search;
          }}
        />
        <Routes>
          <Route path="/worklenz/projects/:projectId" element={<>{children}</>} />
        </Routes>
      </MemoryRouter>
    );
    const hook = renderHook(
      ({ pid, proj }) => useProjectSettingsModal({ projectId: pid, selectedProject: proj }),
      {
        wrapper,
        initialProps: { pid: projectId, proj: selectedProject },
      }
    );
    return { ...hook, getSearch: () => latestSearch };
  };

  it('handleOpenProjectSettings no-ops without selectedProject.id', () => {
    const { result } = renderModalHook('/worklenz/projects/proj-1', 'proj-1', null);

    act(() => {
      result.current();
    });

    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('handleOpenProjectSettings fetches project data and opens modal on success', async () => {
    const project = makeProject('proj-1');
    mocks.fetchProjectDataUnwrap.mockResolvedValueOnce(project);

    const { result } = renderModalHook('/worklenz/projects/proj-1', 'proj-1', project);

    await act(async () => {
      result.current();
    });

    expect(mocks.setDrawerProjectId).toHaveBeenCalledWith('proj-1');
    expect(mocks.fetchProjectData).toHaveBeenCalledWith('proj-1');
    expect(mocks.setProjectData).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(mocks.openProjectSettingsModal).toHaveBeenCalledTimes(1);
    });
  });

  it('handleOpenProjectSettings falls back to selectedProject on fetch failure and opens modal', async () => {
    const project = makeProject('proj-1');
    mocks.fetchProjectDataUnwrap.mockRejectedValueOnce(new Error('Fetch failed'));

    const { result } = renderModalHook('/worklenz/projects/proj-1', 'proj-1', project);

    await act(async () => {
      result.current();
    });

    await waitFor(() => {
      expect(mocks.setProjectData).toHaveBeenCalledWith(project);
      expect(mocks.openProjectSettingsModal).toHaveBeenCalledTimes(1);
    });
  });

  it('opens settings modal on open_settings=1, sets integrations section, and strips params', async () => {
    const project = makeProject('proj-1');
    const { getSearch } = renderModalHook(
      '/worklenz/projects/proj-1?tab=board&open_settings=1&settings_section=integrations',
      'proj-1',
      project
    );

    await waitFor(() => {
      expect(mocks.openProjectSettingsModal).toHaveBeenCalledTimes(1);
    });

    expect(mocks.setDrawerProjectId).toHaveBeenCalledWith('proj-1');
    expect(mocks.setProjectData).toHaveBeenCalledWith(project);
    expect(mocks.setActiveSettingsSection).toHaveBeenCalledWith('integrations');

    const params = new URLSearchParams(getSearch());
    expect(params.get('tab')).toBe('board');
    expect(params.has('open_settings')).toBe(false);
    expect(params.has('settings_section')).toBe(false);
  });

  it('waits until selectedProject matches projectId before opening from open_settings=1', () => {
    renderModalHook(
      '/worklenz/projects/proj-1?open_settings=1',
      'proj-1',
      makeProject('proj-other')
    );

    expect(mocks.openProjectSettingsModal).not.toHaveBeenCalled();
  });
});
