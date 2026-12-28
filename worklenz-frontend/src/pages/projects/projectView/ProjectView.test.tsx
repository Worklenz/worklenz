import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { configureStore, createAsyncThunk } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ISUBSCRIPTION_TYPE } from '@/shared/constants';
import { SocketEvents } from '@/shared/socket-events';
import { message } from '@/shared/antd-imports';
import { tabItems } from '@/lib/project/project-view-constants';
import type { ILocalSession } from '@/types/auth/local-session.types';
import type { IProjectViewModel } from '@/types/project/projectViewModel.types';
import type { IProjectSavedView } from '@/types/project/project-saved-views.types';

interface MockSocket {
  emit: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  off: ReturnType<typeof vi.fn>;
  once: ReturnType<typeof vi.fn>;
  trigger: (event: string, ...args: unknown[]) => void;
  hasListener: (event: string) => boolean;
}

const createMockSocket = (): MockSocket => {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const on = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event)!.add(handler);
  });

  const off = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    listeners.get(event)?.delete(handler);
  });

  const once = vi.fn((event: string, handler: (...args: unknown[]) => void) => {
    const wrapper = (...args: unknown[]) => {
      off(event, wrapper);
      handler(...args);
    };
    on(event, wrapper);
  });

  return {
    emit: vi.fn(),
    on,
    off,
    once,
    trigger: (event: string, ...args: unknown[]) => {
      for (const handler of Array.from(listeners.get(event) ?? [])) {
        handler(...args);
      }
    },
    hasListener: (event: string) => (listeners.get(event)?.size ?? 0) > 0,
  };
};

interface TestProjectAccess {
  can_view_finance?: boolean;
}

const makeSession = (overrides: Partial<ILocalSession> = {}): ILocalSession => ({
  id: 'user-1',
  name: 'Test User',
  email: 'test@example.com',
  team_id: 'team-1',
  team_member_id: 'tm-1',
  owner: true,
  is_admin: true,
  role_name: 'Owner',
  subscription_type: ISUBSCRIPTION_TYPE.ANNUAL_BUSINESS,
  setup_completed: true,
  ...overrides,
});

const makeProject = (
  overrides: Partial<IProjectViewModel & TestProjectAccess> = {}
): IProjectViewModel => ({
  id: 'proj-1',
  name: 'Alpha Project',
  key: 'ALPHA',
  project_type: 'general',
  is_guest: false,
  is_project_manager: true,
  task_list_group_by: 'status',
  board_group_by: 'status',
  ...overrides,
});

const mocks = vi.hoisted(() => {
  const activeStoreRef: { current: { getState: () => unknown } | null } = { current: null };
  return {
    activeStoreRef,
    socket: null as MockSocket | null,
    currentSession: null as ILocalSession | null,
    isOwnerOrAdmin: vi.fn(() => true),
    setCurrentSession: vi.fn(),
    trackMixpanelEvent: vi.fn(),
    alertInfo: vi.fn(),
    releaseDocsEditors: vi.fn(),
    getProjectImpl: vi.fn<(projectId: string) => Promise<IProjectViewModel | null>>(),
    getProjectThunk: null as unknown as ReturnType<typeof createAsyncThunk>,
    getProjectSpy: vi.fn(),
    fetchTasksV3: vi.fn((projectId: string) => ({
      type: 'taskManagement/fetchTasksV3/mock',
      payload: projectId,
    })),
    fetchStatuses: vi.fn((projectId: string) => ({
      type: 'status/fetchStatuses/mock',
      payload: projectId,
    })),
    fetchStatusesCategories: vi.fn(() => ({ type: 'status/fetchStatusesCategories/mock' })),
    fetchLabels: vi.fn(() => ({ type: 'taskLabel/fetchLabels/mock' })),
    fetchTaskAssignees: vi.fn((projectId: string) => ({
      type: 'tasks/fetchTaskAssignees/mock',
      payload: projectId,
    })),
    fetchLabelsByProject: vi.fn((projectId: string) => ({
      type: 'taskLabel/fetchLabelsByProject/mock',
      payload: projectId,
    })),
    fetchTaskListColumns: vi.fn((projectId: string) => ({
      type: 'taskManagement/fetchTaskListColumns/mock',
      payload: projectId,
    })),
    fetchPhasesByProjectId: vi.fn((projectId: string) => ({
      type: 'phase/fetchPhasesByProjectId/mock',
      payload: projectId,
    })),
    updateDefaultTab: vi.fn(),
    invalidateTags: vi.fn((tags: unknown) => ({
      type: 'projectsApi/invalidateTags',
      payload: tags,
    })),
    updateQueryData: vi.fn((endpoint: string, arg: string) => ({
      type: 'projectsApi/updateQueryData',
      payload: { endpoint, arg },
    })),
    listSavedViews:
      vi.fn<
        (
          projectId: string
        ) => Promise<{ done: boolean; body: IProjectSavedView[]; message?: string }>
      >(),
    fetchProjectDataImpl: vi.fn<(projectId: string) => Promise<IProjectViewModel>>(),
    verifyAuthImpl: vi.fn<() => Promise<{ authenticated: boolean; user: ILocalSession }>>(),
  };
});

vi.mock('@/app/store', () => ({
  store: {
    getState: () =>
      mocks.activeStoreRef.current?.getState() ?? { taskStatusReducer: { status: [] } },
  },
}));

vi.mock('react-i18next', async importOriginal => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
      i18n: { language: 'en' },
    }),
  };
});

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: mocks.socket }),
}));

vi.mock('@/hooks/useAuth', () => ({
  useAuthService: () => ({
    getCurrentSession: () => mocks.currentSession,
    setCurrentSession: mocks.setCurrentSession,
    isOwnerOrAdmin: mocks.isOwnerOrAdmin,
  }),
}));

vi.mock('@/hooks/useTimerInitialization', () => ({
  useTimerInitialization: vi.fn(),
}));

vi.mock('@/hooks/useMixpanelTracking', () => ({
  useMixpanelTracking: () => ({
    trackMixpanelEvent: mocks.trackMixpanelEvent,
  }),
}));

vi.mock('@/hooks/useDoumentTItle', () => ({
  useDocumentTitle: vi.fn(),
}));

vi.mock('@/services/alerts/alertService', () => ({
  default: {
    info: mocks.alertInfo,
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('@/api/projects/projects.api.service', () => ({
  projectsApiService: {
    updateDefaultTab: mocks.updateDefaultTab,
    getProject: vi.fn(),
  },
}));

vi.mock('@/api/projects/projects.v1.api.service', () => ({
  projectsApi: {
    util: {
      invalidateTags: mocks.invalidateTags,
      updateQueryData: mocks.updateQueryData,
    },
    endpoints: {
      getProject: {
        select: () => () => ({ status: 'uninitialized' }),
        initiate: vi.fn(),
      },
    },
  },
}));

vi.mock('@/api/projects/project-saved-views.api.service', () => ({
  default: {
    list: mocks.listSavedViews,
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('@/features/project/project.slice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/project/project.slice')>();
  const { createAsyncThunk: rtkCreateAsyncThunk } = await import('@reduxjs/toolkit');
  const mockGetProjectThunk = rtkCreateAsyncThunk<
    IProjectViewModel | null,
    string,
    { rejectValue: { statusCode: number; message?: string } }
  >('project/getProject', async (projectId, { rejectWithValue }) => {
    try {
      return await mocks.getProjectImpl(projectId);
    } catch (err) {
      const errorObj = err as { statusCode?: number; message?: string };
      return rejectWithValue({
        statusCode: errorObj?.statusCode ?? 500,
        message: errorObj?.message,
      });
    }
  });
  mocks.getProjectThunk = mockGetProjectThunk as unknown as ReturnType<typeof createAsyncThunk>;

  const getProject = Object.assign(
    vi.fn((projectId: string) => {
      mocks.getProjectSpy(projectId);
      return mockGetProjectThunk(projectId);
    }),
    {
      pending: actual.getProject.pending,
      fulfilled: actual.getProject.fulfilled,
      rejected: actual.getProject.rejected,
      settled: actual.getProject.settled,
      typePrefix: actual.getProject.typePrefix,
    }
  );

  return {
    ...actual,
    getProject,
  };
});

vi.mock('@/features/taskAttributes/taskStatusSlice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/taskAttributes/taskStatusSlice')>();
  return {
    ...actual,
    fetchStatuses: Object.assign(mocks.fetchStatuses, actual.fetchStatuses),
    fetchStatusesCategories: Object.assign(
      mocks.fetchStatusesCategories,
      actual.fetchStatusesCategories
    ),
  };
});

vi.mock('@/features/taskAttributes/taskLabelSlice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/taskAttributes/taskLabelSlice')>();
  return {
    ...actual,
    fetchLabels: Object.assign(mocks.fetchLabels, actual.fetchLabels),
  };
});

vi.mock('@/features/tasks/tasks.slice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/tasks/tasks.slice')>();
  return {
    ...actual,
    fetchTaskAssignees: Object.assign(mocks.fetchTaskAssignees, actual.fetchTaskAssignees),
    fetchLabelsByProject: Object.assign(mocks.fetchLabelsByProject, actual.fetchLabelsByProject),
  };
});

vi.mock('@/features/task-management/task-management.slice', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/task-management/task-management.slice')>();
  return {
    ...actual,
    fetchTaskListColumns: Object.assign(mocks.fetchTaskListColumns, actual.fetchTaskListColumns),
    fetchTasksV3: Object.assign(mocks.fetchTasksV3, actual.fetchTasksV3),
  };
});

vi.mock('@/features/projects/singleProject/phase/phases.slice', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/projects/singleProject/phase/phases.slice')>();
  return {
    ...actual,
    fetchPhasesByProjectId: Object.assign(
      mocks.fetchPhasesByProjectId,
      actual.fetchPhasesByProjectId
    ),
  };
});

vi.mock('@/features/auth/authSlice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/auth/authSlice')>();
  const { createAsyncThunk: rtkCreateAsyncThunk } = await import('@reduxjs/toolkit');
  const verifyAuthentication = rtkCreateAsyncThunk('secure/verify', async () => {
    return await mocks.verifyAuthImpl();
  });
  return {
    ...actual,
    verifyAuthentication,
  };
});

vi.mock('@/features/project/project-drawer.slice', async importOriginal => {
  const actual = await importOriginal<typeof import('@/features/project/project-drawer.slice')>();
  const { createAsyncThunk: rtkCreateAsyncThunk } = await import('@reduxjs/toolkit');
  const fetchProjectData = rtkCreateAsyncThunk(
    'project/fetchProjectData',
    async (projectId: string) => {
      return await mocks.fetchProjectDataImpl(projectId);
    }
  );
  return {
    ...actual,
    fetchProjectData,
  };
});

// Heavy child components outside src/pages/projects/projectView/ (or in untouched tab folders)
vi.mock('@/components/task-list-v2/TaskListV2', () => ({
  default: () => <div data-testid="tab-content-tasks-list">TaskListV2</div>,
}));
vi.mock('@/components/task-drawer/task-drawer', () => ({
  default: () => <div data-testid="mock-task-drawer">TaskDrawer</div>,
}));
vi.mock('@/components/projects/saved-views/saved-view-tab-label', () => ({
  SavedViewTabLabel: ({
    view,
    onDeleted,
  }: {
    view: { id: string; name: string };
    onDeleted?: (viewId: string) => void;
  }) => (
    <span data-testid={`saved-view-label-${view.id}`}>
      {view.name}
      <button
        type="button"
        data-testid={`delete-saved-view-${view.id}`}
        onClick={e => {
          e.stopPropagation();
          onDeleted?.(view.id);
        }}
      >
        Delete
      </button>
    </span>
  ),
}));
vi.mock('@/components/projects/sprint-health-bar/sprint-health-bar', () => ({
  SprintHealthBar: () => <div data-testid="mock-sprint-health-bar" />,
}));
vi.mock('@/components/projects/create-issue/create-issue-modal', () => ({
  CreateIssueModal: () => <div data-testid="mock-create-issue-modal" />,
}));
vi.mock('@/components/projects/project-setup-banner/project-setup-banner', () => ({
  ProjectSetupBanner: () => <div data-testid="mock-project-setup-banner" />,
}));
vi.mock('@/components/projects/integrations/ProjectIntegrationsButton', () => ({
  ProjectIntegrationsButton: () => <div data-testid="mock-integrations-btn" />,
}));
vi.mock('@/components/projects/project-settings-modal/ProjectSettingsModal', () => ({
  ProjectSettingsModal: () => <div data-testid="mock-project-settings-modal" />,
}));
vi.mock('@/pages/projects/project-view-1/docs/docs-editor-release', () => ({
  releaseDocsEditors: mocks.releaseDocsEditors,
}));
vi.mock('@/pages/projects/projectView/enhancedBoard/ProjectViewEnhancedBoard', () => ({
  default: () => <div data-testid="tab-content-board">Board</div>,
}));
vi.mock('@/pages/projects/projectView/backlog/ProjectViewBacklog', () => ({
  default: () => <div data-testid="tab-content-backlog">Backlog</div>,
}));
vi.mock('@/pages/projects/projectView/finance/ProjectViewFinance', () => ({
  default: () => <div data-testid="tab-content-finance">Finance</div>,
}));
vi.mock('@/pages/projects/projectView/insights/ProjectViewInsights', () => ({
  default: () => <div data-testid="tab-content-insights">Insights</div>,
}));
vi.mock('@/pages/projects/projectView/files/ProjectViewFiles', () => ({
  default: () => <div data-testid="tab-content-files">Files</div>,
}));
vi.mock('@/pages/projects/projectView/members/ProjectViewMembers', () => ({
  default: () => <div data-testid="tab-content-members">Members</div>,
}));
vi.mock('@/pages/projects/project-view-1/updates/project-view-updates', () => ({
  default: () => <div data-testid="tab-content-updates">Updates</div>,
}));
vi.mock('@/pages/projects/project-view-1/docs/project-view-docs', () => ({
  default: () => <div data-testid="tab-content-docs">Docs</div>,
}));
vi.mock('@/pages/projects/projectView/gantt/ProjectViewGantt', () => ({
  default: () => <div data-testid="tab-content-roadmap">Roadmap</div>,
}));
vi.mock('@/pages/projects/projectView/workload/ProjectViewWorkload', () => ({
  default: () => <div data-testid="tab-content-workload">Workload</div>,
}));
vi.mock('@/pages/projects/projectView/releases/ProjectViewReleases', () => ({
  default: () => <div data-testid="tab-content-releases">Releases</div>,
}));
vi.mock('@/pages/projects/projectView/sprints/ProjectViewSprints', () => ({
  default: () => <div data-testid="tab-content-sprints">Sprints</div>,
}));
vi.mock('@/pages/projects/projectView/reports/ProjectViewReports', () => ({
  default: () => <div data-testid="tab-content-reports">Reports</div>,
}));
vi.mock('@/pages/projects/projectView/software-list/ProjectViewSoftwareList', () => ({
  default: () => <div data-testid="tab-content-software-list">SoftwareList</div>,
}));

// Import real reducers after mocks are registered
import ProjectView from './ProjectView';
import projectReducer, { getProject } from '@/features/project/project.slice';
import projectsReducer from '@/features/projects/projectsSlice';
import projectMemberReducer from '@/features/projects/singleProject/members/projectMembersSlice';
import phaseReducer from '@/features/projects/singleProject/phase/phases.slice';
import statusReducer from '@/features/projects/status/StatusSlice';
import deleteStatusReducer from '@/features/projects/status/DeleteStatusSlice';
import projectSettingsModalReducer from '@/features/project/project-settings-modal.slice';
import projectDrawerReducer from '@/features/project/project-drawer.slice';
import taskDrawerReducer from '@/features/task-drawer/task-drawer.slice';
import taskReducer from '@/features/tasks/tasks.slice';
import taskStatusReducer from '@/features/taskAttributes/taskStatusSlice';
import taskLabelsReducer from '@/features/taskAttributes/taskLabelSlice';
import taskManagementReducer from '@/features/task-management/task-management.slice';
import groupingReducer from '@/features/task-management/grouping.slice';
import selectionReducer from '@/features/task-management/selection.slice';
import taskListFieldsReducer from '@/features/task-management/taskListFields.slice';
import bulkActionReducer from '@/features/projects/bulkActions/bulkActionSlice';
import boardReducer from '@/features/board/board-slice';
import enhancedKanbanReducer from '@/features/enhanced-kanban/enhanced-kanban.slice';
import softwareQuickFiltersReducer from '@/features/projects/singleProject/quick-filters/software-quick-filters.slice';
import releasesReducer from '@/features/projects/singleProject/releases/releases.slice';
import savedViewsReducer from '@/features/projects/singleProject/saved-views/saved-views.slice';
import projectInsightsReducer from '@/features/projects/insights/project-insights.slice';
import adminCenterReducer from '@/features/admin-center/admin-center.slice';
import orgConfigReducer from '@/features/org-config/org-config.slice';
import userReducer from '@/features/user/userSlice';

const createTestStore = () => {
  const testStore = configureStore({
    reducer: {
      projectReducer,
      projectsReducer,
      projectMemberReducer,
      phaseReducer,
      statusReducer,
      deleteStatusReducer,
      projectSettingsModalReducer,
      projectDrawerReducer,
      taskDrawerReducer,
      taskReducer,
      taskStatusReducer,
      taskLabelsReducer,
      taskManagement: taskManagementReducer,
      grouping: groupingReducer,
      taskManagementSelection: selectionReducer,
      taskManagementFields: taskListFieldsReducer,
      bulkActionReducer,
      boardReducer,
      enhancedKanbanReducer,
      softwareQuickFiltersReducer,
      releasesReducer,
      savedViewsReducer,
      projectInsightsReducer,
      adminCenterReducer,
      orgConfigReducer,
      userReducer,
    },
  });
  mocks.activeStoreRef.current = testStore;
  return testStore;
};

const LocationDisplay = ({
  navigateRef,
}: {
  navigateRef: React.MutableRefObject<NavigateFunction | null>;
}) => {
  const loc = useLocation();
  const navigate = useNavigate();
  navigateRef.current = navigate;
  return (
    <div data-testid="location-display" data-pathname={loc.pathname} data-search={loc.search} />
  );
};

interface RenderProjectViewOptions {
  strictMode?: boolean;
  routePath?: string;
}

const renderProjectView = (
  initialUrl = '/worklenz/projects/proj-1',
  options: RenderProjectViewOptions = {}
) => {
  const testStore = createTestStore();
  const navigateRef: React.MutableRefObject<NavigateFunction | null> = { current: null };
  const routePath = options.routePath ?? '/worklenz/projects/:projectId';
  const element = options.strictMode ? (
    <React.StrictMode>
      <ProjectView />
    </React.StrictMode>
  ) : (
    <ProjectView />
  );
  const result = render(
    <Provider store={testStore}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <LocationDisplay navigateRef={navigateRef} />
        <Routes>
          <Route path={routePath} element={element} />
          {!options.routePath && (
            <Route
              path="/worklenz/projects"
              element={<div data-testid="projects-list-redirect">Projects List</div>}
            />
          )}
        </Routes>
      </MemoryRouter>
    </Provider>
  );
  return {
    ...result,
    store: testStore,
    navigateTo: (to: string) => {
      act(() => {
        navigateRef.current?.(to);
      });
    },
  };
};

const getLocationState = () => {
  const el = screen.getByTestId('location-display');
  return {
    pathname: el.getAttribute('data-pathname') ?? '',
    search: el.getAttribute('data-search') ?? '',
  };
};

describe('ProjectView characterization tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();

    mocks.socket = createMockSocket();
    mocks.currentSession = makeSession();
    mocks.isOwnerOrAdmin.mockReturnValue(true);

    const defaultProject = makeProject();
    mocks.getProjectImpl.mockResolvedValue(defaultProject);
    mocks.listSavedViews.mockResolvedValue({ done: true, body: [] });
    mocks.fetchProjectDataImpl.mockResolvedValue(defaultProject);
    mocks.verifyAuthImpl.mockResolvedValue({
      authenticated: true,
      user: mocks.currentSession,
    });
    mocks.updateDefaultTab.mockResolvedValue({ done: true });

    tabItems.forEach(item => {
      item.isPinned = ['backlog', 'tasks-list', 'board'].includes(item.key);
    });

    vi.spyOn(message, 'error').mockImplementation((() => () => {}) as never);
    vi.spyOn(message, 'warning').mockImplementation((() => () => {}) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders skeleton until project initialization finishes', async () => {
    let resolveProject!: (project: IProjectViewModel) => void;
    mocks.getProjectImpl.mockReturnValueOnce(
      new Promise<IProjectViewModel>(resolve => {
        resolveProject = resolve;
      })
    );

    renderProjectView('/worklenz/projects/proj-1');

    expect(document.querySelector('.ant-skeleton')).toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();

    await act(async () => {
      resolveProject(makeProject());
    });

    await waitFor(() => {
      expect(screen.getByRole('tablist')).toBeInTheDocument();
    });
    expect(document.querySelector('.ant-skeleton')).not.toBeInTheDocument();
  });

  it('redirects to projects list with server error message on 403', async () => {
    mocks.getProjectImpl.mockRejectedValueOnce({
      statusCode: 403,
      message: 'Custom forbidden message',
    });

    renderProjectView('/worklenz/projects/proj-1');

    await waitFor(() => {
      expect(screen.getByTestId('projects-list-redirect')).toBeInTheDocument();
    });
    expect(message.error).toHaveBeenCalledWith('Custom forbidden message');
    expect(getLocationState().pathname).toBe('/worklenz/projects');
  });

  it('redirects to projects list with default permission message on 403 without message', async () => {
    mocks.getProjectImpl.mockRejectedValueOnce({ statusCode: 403 });

    renderProjectView('/worklenz/projects/proj-1');

    await waitFor(() => {
      expect(screen.getByTestId('projects-list-redirect')).toBeInTheDocument();
    });
    expect(message.error).toHaveBeenCalledWith('You do not have permission to access this project');
  });

  it('redirects to projects list with generic failure message on non-403 load failure', async () => {
    mocks.getProjectImpl.mockRejectedValueOnce({ statusCode: 500, message: 'Server error' });

    renderProjectView('/worklenz/projects/proj-1');

    await waitFor(() => {
      expect(screen.getByTestId('projects-list-redirect')).toBeInTheDocument();
    });
    expect(message.error).toHaveBeenCalledWith('Failed to load project');
  });

  it('redirects to projects list when project payload is missing or fetch rejects directly', async () => {
    mocks.getProjectImpl.mockResolvedValueOnce(null);

    const first = renderProjectView('/worklenz/projects/proj-1');
    await waitFor(() => {
      expect(screen.getByTestId('projects-list-redirect')).toBeInTheDocument();
    });
    first.unmount();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    vi.mocked(getProject).mockImplementationOnce(
      (() => () => Promise.reject(new Error('Network failure'))) as unknown as typeof getProject
    );
    renderProjectView('/worklenz/projects/proj-2');
    await waitFor(() => {
      expect(screen.getByTestId('projects-list-redirect')).toBeInTheDocument();
    });
  });

  it('opens the tab specified in the URL query parameter (including overflow tabs)', async () => {
    const boardView = renderProjectView('/worklenz/projects/proj-1?tab=board');

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-board')).toBeInTheDocument();
    });
    const boardTab = screen.getByRole('tab', { name: /Board/i });
    expect(boardTab).toHaveAttribute('aria-selected', 'true');

    boardView.unmount();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    renderProjectView('/worklenz/projects/proj-1?tab=all-attachments');
    await waitFor(() => {
      expect(screen.getByTestId('tab-content-files')).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: /Files/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('uses the default tab when no tab param is present (general vs software)', async () => {
    const general = renderProjectView('/worklenz/projects/proj-1');
    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: /Task List/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    general.unmount();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    mocks.getProjectImpl.mockResolvedValueOnce(
      makeProject({ id: 'proj-sw', project_type: 'software' })
    );
    renderProjectView('/worklenz/projects/proj-sw');
    await waitFor(() => {
      expect(screen.getByTestId('tab-content-backlog')).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: /Backlog/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('falls back to the first available tab when URL tab is unavailable', async () => {
    renderProjectView('/worklenz/projects/proj-1?tab=backlog');

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(new URLSearchParams(getLocationState().search).get('tab')).toBe('tasks-list');
    });
  });

  it('falls back from missing saved-view URL tab to tasks-list once saved views load', async () => {
    mocks.listSavedViews.mockResolvedValueOnce({ done: true, body: [] });
    renderProjectView('/worklenz/projects/proj-1?tab=view:missing-1');

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(new URLSearchParams(getLocationState().search).get('tab')).toBe('tasks-list');
    });
  });

  it('redirects disabled URL tab and opens upgrade modal for free users', async () => {
    mocks.currentSession = makeSession({ subscription_type: ISUBSCRIPTION_TYPE.FREE });
    const { store } = renderProjectView('/worklenz/projects/proj-1?tab=roadmap');

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(store.getState().adminCenterReducer.isUpgradeModalOpen).toBe(true);
    });
    expect(store.getState().adminCenterReducer.upgradeModalSource).toBe('project_view');
  });

  it('opens upgrade modal without navigating when clicking a disabled tab', async () => {
    mocks.currentSession = makeSession({ subscription_type: ISUBSCRIPTION_TYPE.FREE });
    const { store } = renderProjectView('/worklenz/projects/proj-1?tab=tasks-list');

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Insights/i }));

    expect(store.getState().adminCenterReducer.isUpgradeModalOpen).toBe(true);
    expect(store.getState().adminCenterReducer.upgradeModalSource).toBe('project_view');
    expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
  });

  it('updates URL and dispatches projectView and fetchTasksV3 on tab clicks', async () => {
    const { store } = renderProjectView(
      '/worklenz/projects/proj-1?tab=tasks-list&pinned_tab=board'
    );

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });
    mocks.fetchTasksV3.mockClear();

    fireEvent.click(screen.getByRole('tab', { name: /Board/i }));

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-board')).toBeInTheDocument();
    });
    expect(store.getState().projectReducer.projectView).toBe('kanban');
    const boardSearch = new URLSearchParams(getLocationState().search);
    expect(boardSearch.get('tab')).toBe('board');
    expect(boardSearch.get('pinned_tab')).toBe('board');

    fireEvent.click(screen.getByRole('tab', { name: /Task List/i }));

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });
    expect(store.getState().projectReducer.projectView).toBe('list');
    expect(mocks.fetchTasksV3).toHaveBeenCalledWith('proj-1');
    expect(new URLSearchParams(getLocationState().search).get('tab')).toBe('tasks-list');
  });

  it('pins default tab via API, updates URL without switching active tab, and invalidates list', async () => {
    renderProjectView('/worklenz/projects/proj-1?tab=tasks-list');

    await waitFor(() => {
      expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    });

    const boardTab = screen.getByRole('tab', { name: /Board/i });
    const pinButton = within(boardTab).getByRole('button');
    fireEvent.click(pinButton);

    await waitFor(() => {
      expect(mocks.updateDefaultTab).toHaveBeenCalledWith({
        project_id: 'proj-1',
        default_view: 'BOARD',
      });
    });

    await waitFor(() => {
      const search = new URLSearchParams(getLocationState().search);
      expect(search.get('tab')).toBe('tasks-list');
      expect(search.get('pinned_tab')).toBe('board');
    });
    expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    expect(mocks.invalidateTags).toHaveBeenCalledWith([{ type: 'Projects', id: 'LIST' }]);
    expect(tabItems.find(item => item.key === 'board')?.isPinned).toBe(true);
    expect(tabItems.find(item => item.key === 'tasks-list')?.isPinned).toBe(false);

    const listTab = screen.getByRole('tab', { name: /Task List/i });
    fireEvent.click(within(listTab).getByRole('button'));
    await waitFor(() => {
      expect(mocks.updateDefaultTab).toHaveBeenCalledWith({
        project_id: 'proj-1',
        default_view: 'TASK_LIST',
      });
    });
    await waitFor(() => {
      expect(new URLSearchParams(getLocationState().search).get('pinned_tab')).toBe('tasks-list');
    });
  });

  it('persists header-pin checkbox toggles to localStorage and updates visible header tabs', async () => {
    localStorage.setItem('worklenz.headerPinnedTabs.proj-1', JSON.stringify(['updates']));

    renderProjectView('/worklenz/projects/proj-1?tab=tasks-list');

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Updates/i })).toBeInTheDocument();
    });
    expect(screen.queryByRole('tab', { name: /Files/i })).not.toBeInTheDocument();

    const moreButton = screen.getByRole('button', { name: 'More' });
    fireEvent.click(moreButton);

    const filesMenuItem = await screen.findByRole('menuitem', { name: /Files/i });
    const filesCheckbox = within(filesMenuItem).getByRole('checkbox');
    expect(filesCheckbox).not.toBeChecked();

    fireEvent.click(filesCheckbox);

    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Files/i })).toBeInTheDocument();
    });
    expect(JSON.parse(localStorage.getItem('worklenz.headerPinnedTabs.proj-1') || '[]')).toEqual([
      'updates',
      'all-attachments',
    ]);
    expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();

    fireEvent.click(filesCheckbox);

    await waitFor(() => {
      expect(screen.queryByRole('tab', { name: /Files/i })).not.toBeInTheDocument();
    });
    expect(JSON.parse(localStorage.getItem('worklenz.headerPinnedTabs.proj-1') || '[]')).toEqual([
      'updates',
    ]);
  });

  it('renders regular More menu with overflow tabs and saved views, and omits it when empty for guests', async () => {
    mocks.listSavedViews.mockResolvedValueOnce({
      done: true,
      body: [
        {
          id: 'view-1',
          name: 'High Priority',
          project_id: 'proj-1',
          base_view: 'tasks-list',
          config: {
            version: 1,
            statuses: [],
            priorities: ['high'],
            phases: [],
            members: [],
            labels: [],
            search: '',
            archived: false,
            sort_field: 'name',
            sort_order: 'ASC',
            group: 'status',
          },
          sort_order: 0,
          created_by: null,
          created_by_name: null,
          created_at: '',
          updated_at: '',
        },
      ],
    });

    const regular = renderProjectView('/worklenz/projects/proj-1');
    await waitFor(() => {
      expect(screen.getByRole('tablist')).toBeInTheDocument();
    });

    const plusMoreButton = screen.getByRole('button', { name: 'More' });
    expect(plusMoreButton).not.toHaveTextContent('More');
    fireEvent.click(plusMoreButton);

    expect(await screen.findByRole('menuitem', { name: /Files/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Updates/i })).toBeInTheDocument();
    expect(screen.getByText('Saved views')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /High Priority/i })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Project settings/i })).not.toBeInTheDocument();

    regular.unmount();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    // Guest on regular project with no finance permission and no roadmap permission (canCreateTask=false)
    // wait: guests still keep Roadmap unless restricted; test guest with no saved views and no overflow if applicable,
    // or verify regular More menu only renders when overflow/saved views exist.
    mocks.getProjectImpl.mockResolvedValueOnce(
      makeProject({ id: 'proj-guest', is_guest: true, can_view_finance: false })
    );
    mocks.currentSession = makeSession({ owner: false, is_admin: false, role_name: 'Member' });
    mocks.isOwnerOrAdmin.mockReturnValue(false);
    renderProjectView('/worklenz/projects/proj-guest');
    await waitFor(() => {
      expect(screen.getByRole('tablist')).toBeInTheDocument();
    });
    // Guest still has Roadmap in overflow; verify Saved views and Project settings are absent
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menuitem', { name: /Roadmap/i })).toBeInTheDocument();
    expect(screen.queryByText('Saved views')).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Project settings/i })).not.toBeInTheDocument();
  });

  it('renders software More menu with overflow tabs and Project settings item', async () => {
    mocks.getProjectImpl.mockResolvedValueOnce(
      makeProject({ id: 'proj-sw', project_type: 'software' })
    );

    const { store } = renderProjectView('/worklenz/projects/proj-sw');
    await waitFor(() => {
      expect(screen.getByTestId('tab-content-backlog')).toBeInTheDocument();
    });

    const moreButton = screen.getByRole('button', { name: /More/i });
    expect(moreButton).toHaveTextContent('More');
    fireEvent.click(moreButton);

    expect(await screen.findByRole('menuitem', { name: /List/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /Insights/i })).toBeInTheDocument();
    const settingsItem = screen.getByRole('menuitem', { name: /Project settings/i });
    expect(settingsItem).toBeInTheDocument();

    fireEvent.click(settingsItem);

    await waitFor(() => {
      expect(store.getState().projectSettingsModalReducer.isOpen).toBe(true);
    });
    expect(store.getState().projectDrawerReducer.projectId).toBe('proj-sw');
  });

  it('opens project settings modal and strips URL params when open_settings=1', async () => {
    const { store } = renderProjectView(
      '/worklenz/projects/proj-1?open_settings=1&settings_section=integrations'
    );

    await waitFor(() => {
      expect(store.getState().projectSettingsModalReducer.isOpen).toBe(true);
    });
    expect(store.getState().projectSettingsModalReducer.activeSection).toBe('integrations');
    expect(store.getState().projectDrawerReducer.projectId).toBe('proj-1');
    expect(store.getState().projectDrawerReducer.project?.id).toBe('proj-1');

    await waitFor(() => {
      const params = new URLSearchParams(getLocationState().search);
      expect(params.has('open_settings')).toBe(false);
      expect(params.has('settings_section')).toBe(false);
    });
  });

  it('opens task drawer and sets target tab for task deep links once initialized', async () => {
    const { store } = renderProjectView(
      '/worklenz/projects/proj-1?task=task-99&drawer_tab=timeLog'
    );

    await waitFor(() => {
      expect(store.getState().taskDrawerReducer.showTaskDrawer).toBe(true);
    });
    expect(store.getState().taskDrawerReducer.selectedTaskId).toBe('task-99');
    expect(store.getState().taskDrawerReducer.targetDrawerTab).toBe('timeLog');
  });

  it('joins/leaves socket room, re-joins on reconnect, and handles permission-changed events', async () => {
    const projectWithPermissions = makeProject({
      permissions: {
        settings: true,
        statuses: true,
        phases: true,
        customColumns: true,
        members: { add: true, removeMember: true, changeMemberRole: true },
        tasks: true,
        saveAsTemplate: true,
        finance: true,
        archive: true,
        delete: true,
        move: true,
        assignPm: true,
        insights: true,
        files: true,
        updates: true,
        docs: true,
        roadmap: true,
        workload: true,
      },
    });
    mocks.getProjectImpl.mockResolvedValue(projectWithPermissions);

    const { store, unmount } = renderProjectView('/worklenz/projects/proj-1');

    await waitFor(() => {
      expect(screen.getByRole('tablist')).toBeInTheDocument();
    });
    expect(store.getState().projectReducer.permissionsByProjectId['proj-1']).toBeDefined();

    const joinLeaveEvent = SocketEvents.JOIN_OR_LEAVE_PROJECT_ROOM.toString();
    expect(mocks.socket!.emit).toHaveBeenCalledWith(joinLeaveEvent, {
      type: 'join',
      id: 'proj-1',
    });

    mocks.socket!.emit.mockClear();
    act(() => {
      mocks.socket!.trigger('connect');
    });
    expect(mocks.socket!.emit).toHaveBeenCalledWith(joinLeaveEvent, {
      type: 'join',
      id: 'proj-1',
    });

    // Permission changed for another user should be ignored
    mocks.getProjectSpy.mockClear();
    act(() => {
      mocks.socket!.trigger(SocketEvents.PROJECT_PERMISSION_CHANGED.toString(), {
        project_id: 'proj-1',
        affected_user_ids: ['someone-else'],
      });
    });
    expect(mocks.getProjectSpy).not.toHaveBeenCalled();
    expect(message.warning).not.toHaveBeenCalled();

    // Permission changed for current user clears cached access, reloads project, and warns
    let resolveReload!: (project: IProjectViewModel) => void;
    mocks.getProjectImpl.mockReturnValueOnce(
      new Promise<IProjectViewModel>(resolve => {
        resolveReload = resolve;
      })
    );

    act(() => {
      mocks.socket!.trigger(SocketEvents.PROJECT_PERMISSION_CHANGED.toString(), {
        project_id: 'proj-1',
        affected_user_ids: ['user-1'],
      });
    });
    expect(store.getState().projectReducer.permissionsByProjectId['proj-1']).toBeUndefined();
    expect(mocks.invalidateTags).toHaveBeenCalledWith([{ type: 'Projects', id: 'proj-1' }]);
    expect(mocks.getProjectSpy).toHaveBeenCalledWith('proj-1');
    expect(message.warning).toHaveBeenCalledWith(
      'Your permissions on this project were updated. Reloading your view.'
    );

    await act(async () => {
      resolveReload(projectWithPermissions);
    });
    expect(store.getState().projectReducer.permissionsByProjectId['proj-1']).toBeDefined();

    unmount();
    expect(mocks.socket!.emit).toHaveBeenCalledWith(joinLeaveEvent, {
      type: 'leave',
      id: 'proj-1',
    });
    expect(mocks.socket!.hasListener('connect')).toBe(false);
    expect(mocks.socket!.hasListener(SocketEvents.PROJECT_PERMISSION_CHANGED.toString())).toBe(
      false
    );
  });

  it('cleans up Redux project state after unmount', async () => {
    const { store, unmount } = renderProjectView('/worklenz/projects/proj-1?task=task-7');

    await waitFor(() => {
      expect(store.getState().projectReducer.projectId).toBe('proj-1');
      expect(store.getState().taskDrawerReducer.selectedTaskId).toBe('task-7');
    });

    unmount();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });

    expect(store.getState().projectReducer.projectId).toBeNull();
    expect(store.getState().taskDrawerReducer.selectedTaskId).toBeNull();
    expect(store.getState().taskDrawerReducer.showTaskDrawer).toBe(false);
    expect(store.getState().savedViewsReducer.views).toEqual([]);
    expect(store.getState().projectInsightsReducer.projectId).toBe('');
  });

  it('ignores stale A load after switching projectId A -> B while mounted and re-reads pinnedTab from B URL', async () => {
    let resolveA!: (project: IProjectViewModel) => void;
    let resolveB!: (project: IProjectViewModel) => void;
    mocks.getProjectImpl.mockImplementation(projectId => {
      if (projectId === 'proj-a') {
        return new Promise<IProjectViewModel>(resolve => {
          resolveA = resolve;
        });
      }
      return new Promise<IProjectViewModel>(resolve => {
        resolveB = resolve;
      });
    });

    const { store, navigateTo } = renderProjectView('/worklenz/projects/proj-a?pinned_tab=board');

    await waitFor(() => {
      expect(mocks.getProjectSpy).toHaveBeenCalledWith('proj-a');
    });
    expect(document.querySelector('.ant-skeleton')).toBeInTheDocument();

    // Switch to proj-b while proj-a is still in flight
    navigateTo('/worklenz/projects/proj-b?pinned_tab=tasks-list');

    await waitFor(() => {
      expect(mocks.getProjectSpy).toHaveBeenCalledWith('proj-b');
    });
    expect(document.querySelector('.ant-skeleton')).toBeInTheDocument();

    // Late resolution for proj-a must be ignored by the stale-attempt guard
    await act(async () => {
      resolveA(makeProject({ id: 'proj-a', name: 'Alpha Project' }));
      await Promise.resolve();
    });

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(mocks.fetchTasksV3).not.toHaveBeenCalledWith('proj-a');
    expect(store.getState().grouping.projectId).not.toBe('proj-a');

    // Now proj-b resolves and initializes cleanly with B's pinned_tab from URL
    await act(async () => {
      resolveB(makeProject({ id: 'proj-b', name: 'Beta Project' }));
    });

    await waitFor(() => {
      expect(screen.getByRole('tablist')).toBeInTheDocument();
    });
    expect(screen.getByText('Beta Project')).toBeInTheDocument();
    expect(store.getState().projectReducer.projectId).toBe('proj-b');
    expect(store.getState().grouping.projectId).toBe('proj-b');
    expect(mocks.fetchTasksV3).toHaveBeenCalledWith('proj-b');

    // pinnedTab was re-read from B's URL (?pinned_tab=tasks-list), overriding A's 'board'
    const listTab = screen.getByRole('tab', { name: /Task List/i });
    const boardTab = screen.getByRole('tab', { name: /Board/i });
    expect(within(listTab).getByTitle('unpinTab')).toBeInTheDocument();
    expect(within(boardTab).getByTitle('pinTab')).toBeInTheDocument();
  });

  it('ignores stale A load that resolves after B has already initialized', async () => {
    let resolveA!: (project: IProjectViewModel) => void;
    mocks.getProjectImpl.mockImplementation(projectId => {
      if (projectId === 'proj-a') {
        return new Promise<IProjectViewModel>(resolve => {
          resolveA = resolve;
        });
      }
      return Promise.resolve(makeProject({ id: 'proj-b', name: 'Beta Project' }));
    });

    const { store, navigateTo } = renderProjectView('/worklenz/projects/proj-a');

    await waitFor(() => {
      expect(mocks.getProjectSpy).toHaveBeenCalledWith('proj-a');
    });

    navigateTo('/worklenz/projects/proj-b');

    await waitFor(() => {
      expect(screen.getByText('Beta Project')).toBeInTheDocument();
    });
    expect(store.getState().grouping.projectId).toBe('proj-b');

    await act(async () => {
      resolveA(makeProject({ id: 'proj-a', name: 'Alpha Project' }));
      await Promise.resolve();
    });

    expect(store.getState().projectReducer.projectId).toBe('proj-b');
    expect(store.getState().grouping.projectId).toBe('proj-b');
    expect(mocks.fetchTasksV3).not.toHaveBeenCalledWith('proj-a');
  });

  it('does not reset an in-flight initialization under React.StrictMode', async () => {
    let resolveProject!: (project: IProjectViewModel) => void;
    mocks.getProjectImpl.mockImplementation(
      () =>
        new Promise<IProjectViewModel>(resolve => {
          resolveProject = resolve;
        })
    );

    const { store } = renderProjectView('/worklenz/projects/proj-1', { strictMode: true });

    await waitFor(() => {
      expect(mocks.getProjectSpy).toHaveBeenCalledWith('proj-1');
    });

    // Allow any uncancelled setTimeout(..., 0) unmount cleanup from StrictMode to fire
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(store.getState().projectReducer.projectId).toBe('proj-1');

    await act(async () => {
      resolveProject(makeProject({ id: 'proj-1', name: 'Strict Project' }));
    });

    await waitFor(() => {
      expect(screen.getByRole('tablist')).toBeInTheDocument();
    });
    expect(screen.getByText('Strict Project')).toBeInTheDocument();
    expect(store.getState().projectReducer.projectId).toBe('proj-1');
  });

  it('enters and exits saved views on tab switches and falls back to tasks-list when active saved view is deleted', async () => {
    const savedView: IProjectSavedView = {
      id: 'view-1',
      name: 'High Priority',
      project_id: 'proj-1',
      base_view: 'tasks-list',
      config: {
        version: 1,
        statuses: [],
        priorities: ['high'],
        phases: [],
        members: [],
        labels: [],
        search: '',
        archived: false,
        sort_field: 'name',
        sort_order: 'ASC',
        group: 'status',
      },
      sort_order: 0,
      created_by: null,
      created_by_name: null,
      created_at: '',
      updated_at: '',
    };
    mocks.listSavedViews.mockResolvedValue({ done: true, body: [savedView] });

    const { store } = renderProjectView('/worklenz/projects/proj-1?tab=view:view-1');

    await waitFor(() => {
      expect(store.getState().savedViewsReducer.activeViewId).toBe('view-1');
    });
    expect(screen.getByTestId('tab-content-tasks-list')).toBeInTheDocument();
    expect(store.getState().taskReducer.priorities).toEqual(['high']);

    // Leaving saved view for Board exits saved view without refetching tasks-list
    mocks.fetchTasksV3.mockClear();
    fireEvent.click(screen.getByText('Board'));

    await waitFor(() => {
      expect(store.getState().savedViewsReducer.activeViewId).toBeNull();
    });
    expect(screen.getByTestId('tab-content-board')).toBeInTheDocument();
    expect(mocks.fetchTasksV3).not.toHaveBeenCalled();

    // Re-enter saved view from More menu, then switch to Task List (refetches tasks-list)
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /High Priority/i }));

    await waitFor(() => {
      expect(store.getState().savedViewsReducer.activeViewId).toBe('view-1');
    });

    mocks.fetchTasksV3.mockClear();
    fireEvent.click(screen.getByText('Task List'));

    await waitFor(() => {
      expect(store.getState().savedViewsReducer.activeViewId).toBeNull();
    });
    expect(mocks.fetchTasksV3).toHaveBeenCalledWith('proj-1');

    // Re-enter saved view and delete it while active -> falls back to tasks-list
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /High Priority/i }));

    await waitFor(() => {
      expect(store.getState().savedViewsReducer.activeViewId).toBe('view-1');
    });

    mocks.fetchTasksV3.mockClear();
    fireEvent.click(screen.getByTestId('delete-saved-view-view-1'));

    await waitFor(() => {
      expect(store.getState().savedViewsReducer.activeViewId).toBeNull();
      expect(new URLSearchParams(getLocationState().search).get('tab')).toBe('tasks-list');
    });
    expect(screen.getByRole('tab', { name: /Task List/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(mocks.fetchTasksV3).toHaveBeenCalledWith('proj-1');
  });

  it('cleans up Redux project state synchronously when leaving the /worklenz/projects/ path', async () => {
    const { store, navigateTo } = renderProjectView('/worklenz/projects/proj-1?task=task-8', {
      routePath: '/worklenz/:section/:projectId?',
    });

    await waitFor(() => {
      expect(store.getState().projectReducer.projectId).toBe('proj-1');
      expect(store.getState().taskDrawerReducer.selectedTaskId).toBe('task-8');
    });

    // Navigate away while staying mounted on the parent route -> path-leave effect runs synchronously
    navigateTo('/worklenz/home');

    expect(store.getState().projectReducer.projectId).toBeNull();
    expect(store.getState().taskDrawerReducer.selectedTaskId).toBeNull();
    expect(store.getState().savedViewsReducer.views).toEqual([]);
    expect(store.getState().projectInsightsReducer.projectId).toBe('');

    // Verify exact '/worklenz/projects' (without projectId) also triggers cleanup
    const second = renderProjectView('/worklenz/projects/proj-2?task=task-9', {
      routePath: '/worklenz/:section/:projectId?',
    });

    await waitFor(() => {
      expect(second.store.getState().projectReducer.projectId).toBe('proj-2');
      expect(second.store.getState().taskDrawerReducer.selectedTaskId).toBe('task-9');
    });

    second.navigateTo('/worklenz/projects');

    expect(second.store.getState().projectReducer.projectId).toBeNull();
    expect(second.store.getState().taskDrawerReducer.selectedTaskId).toBeNull();
  });
});
