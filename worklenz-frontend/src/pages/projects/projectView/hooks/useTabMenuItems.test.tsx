import React from 'react';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';

const mocks = vi.hoisted(() => ({
  getFilteredTabItems: vi.fn(),
}));

vi.mock('@/lib/project/project-view-constants', () => ({
  getFilteredTabItems: mocks.getFilteredTabItems,
}));

vi.mock('@/components/task-list-v2/TaskListV2', () => ({
  default: () => <div data-testid="task-list-v2" />,
}));

vi.mock('@/components/projects/saved-views/saved-view-tab-label', () => ({
  SavedViewTabLabel: ({
    view,
    isActive,
    canEdit,
    onDeleted,
  }: {
    view: IProjectSavedView;
    isActive: boolean;
    canEdit: boolean;
    onDeleted: (id: string) => void;
  }) => (
    <div
      data-testid={`saved-view-label-${view.id}`}
      data-active={String(isActive)}
      data-can-edit={String(canEdit)}
      onClick={() => onDeleted(view.id)}
    >
      {view.name}
    </div>
  ),
}));

vi.mock('../components/ProjectTabLabel', () => ({
  ProjectTabLabel: ({
    label,
    disabled,
    disabledReason,
    showPin,
    isPinned,
    onPin,
  }: {
    label: React.ReactNode;
    disabled?: boolean;
    disabledReason?: string;
    showPin: boolean;
    isPinned?: boolean;
    onPin?: () => void;
  }) => (
    <div
      data-testid={`project-tab-label-${String(label)}`}
      data-disabled={String(Boolean(disabled))}
      data-reason={disabledReason ?? ''}
      data-show-pin={String(showPin)}
      data-pinned={String(Boolean(isPinned))}
      onClick={() => onPin?.()}
    >
      {label}
    </div>
  ),
}));

import { useTabMenuItems, type UseTabMenuItemsParams } from './useTabMenuItems';

const makeSession = (): ILocalSession => ({
  id: 'user-1',
  name: 'User',
  email: 'u@example.com',
});

const makeProject = (overrides: Partial<IProjectViewModel> = {}): IProjectViewModel => ({
  id: 'proj-1',
  name: 'Alpha',
  is_guest: false,
  ...overrides,
});

const makeSavedView = (id: string, name: string): IProjectSavedView => ({
  id,
  project_id: 'proj-1',
  name,
  base_view: 'tasks-list',
  config: {
    version: 1,
    priorities: [],
    statuses: [],
    phases: [],
    members: [],
    labels: [],
    search: '',
    archived: false,
    group: 'status',
    sort_field: '',
    sort_order: 'ASC',
  },
  sort_order: 0,
  created_by: null,
  created_by_name: null,
  created_at: '',
  updated_at: '',
});

describe('useTabMenuItems', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getFilteredTabItems.mockReturnValue([
      { key: 'tasks-list', label: 'Task List', disabled: false, element: <div>list</div> },
      { key: 'board', label: 'Board', disabled: false, element: <div>board</div> },
      {
        key: 'roadmap',
        label: 'Roadmap',
        disabled: true,
        disabledReason: 'Upgrade',
        element: <div>roadmap</div>,
      },
      { key: 'all-attachments', label: 'Files', disabled: false, element: <div>files</div> },
    ]);
  });

  const makeParams = (overrides: Partial<UseTabMenuItemsParams> = {}): UseTabMenuItemsParams => ({
    projectId: 'proj-1',
    translationsReady: true,
    currentSession: makeSession(),
    selectedProject: makeProject(),
    canCreateTask: true,
    isSoftwareProject: false,
    primaryTabKeys: ['tasks-list', 'board'],
    headerPinnedTabs: [],
    activeTab: 'tasks-list',
    pinnedTab: 'tasks-list',
    pinToDefaultTab: vi.fn(),
    savedViews: [],
    handleSavedViewDeleted: vi.fn(),
    ...overrides,
  });

  it('returns empty array when translations are not ready', () => {
    const { result } = renderHook(() => useTabMenuItems(makeParams({ translationsReady: false })));
    expect(result.current).toEqual([]);
  });

  it('includes primary, header-pinned, and active overflow tabs with ProjectTabLabel props', () => {
    const pinToDefaultTab = vi.fn();
    const { result } = renderHook(() =>
      useTabMenuItems(
        makeParams({
          headerPinnedTabs: ['roadmap'],
          activeTab: 'all-attachments',
          pinnedTab: 'tasks-list',
          pinToDefaultTab,
        })
      )
    );

    expect(result.current.map(item => item.key)).toEqual([
      'tasks-list',
      'board',
      'roadmap',
      'all-attachments',
    ]);
    expect(result.current.every(item => item.disabled === false)).toBe(true);

    render(
      <>
        {result.current.map(item => (
          <React.Fragment key={item.key}>{item.label}</React.Fragment>
        ))}
      </>
    );

    const listLabel = screen.getByTestId('project-tab-label-Task List');
    expect(listLabel).toHaveAttribute('data-show-pin', 'true');
    expect(listLabel).toHaveAttribute('data-pinned', 'true');

    const boardLabel = screen.getByTestId('project-tab-label-Board');
    expect(boardLabel).toHaveAttribute('data-show-pin', 'true');
    expect(boardLabel).toHaveAttribute('data-pinned', 'false');
    fireEvent.click(boardLabel);
    expect(pinToDefaultTab).toHaveBeenCalledWith('board');

    const roadmapLabel = screen.getByTestId('project-tab-label-Roadmap');
    expect(roadmapLabel).toHaveAttribute('data-disabled', 'true');
    expect(roadmapLabel).toHaveAttribute('data-reason', 'Upgrade');
    expect(roadmapLabel).toHaveAttribute('data-show-pin', 'false');
  });

  it('appends active or header-pinned saved views for regular projects and respects is_guest', () => {
    const handleSavedViewDeleted = vi.fn();
    const { result } = renderHook(() =>
      useTabMenuItems(
        makeParams({
          activeTab: 'view:v-active',
          headerPinnedTabs: ['view:v-pinned'],
          selectedProject: makeProject({ is_guest: true }),
          savedViews: [
            makeSavedView('v-active', 'Active View'),
            makeSavedView('v-pinned', 'Pinned View'),
            makeSavedView('v-hidden', 'Hidden View'),
          ],
          handleSavedViewDeleted,
        })
      )
    );

    expect(result.current.map(item => item.key)).toEqual([
      'tasks-list',
      'board',
      'view:v-active',
      'view:v-pinned',
    ]);

    render(
      <>
        {result.current.map(item => (
          <React.Fragment key={item.key}>{item.label}</React.Fragment>
        ))}
      </>
    );

    const activeLabel = screen.getByTestId('saved-view-label-v-active');
    expect(activeLabel).toHaveAttribute('data-active', 'true');
    expect(activeLabel).toHaveAttribute('data-can-edit', 'false');
    fireEvent.click(activeLabel);
    expect(handleSavedViewDeleted).toHaveBeenCalledWith('v-active');

    expect(screen.queryByTestId('saved-view-label-v-hidden')).not.toBeInTheDocument();
  });

  it('hides pin buttons and saved views for software projects', () => {
    const { result } = renderHook(() =>
      useTabMenuItems(
        makeParams({
          isSoftwareProject: true,
          activeTab: 'view:v-1',
          savedViews: [makeSavedView('v-1', 'View 1')],
        })
      )
    );

    expect(result.current.map(item => item.key)).toEqual(['tasks-list', 'board']);

    render(
      <>
        {result.current.map(item => (
          <React.Fragment key={item.key}>{item.label}</React.Fragment>
        ))}
      </>
    );

    expect(screen.getByTestId('project-tab-label-Task List')).toHaveAttribute(
      'data-show-pin',
      'false'
    );
  });
});
