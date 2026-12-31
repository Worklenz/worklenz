import { createAsyncThunk, createSlice, PayloadAction } from '@reduxjs/toolkit';
import type { RootState } from '@/app/store';
import { IProjectTask } from '@/types/project/projectTasksViewModel.types';
import { ITaskListColumn, ITaskListGroup } from '@/types/tasks/taskList.types';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { ITaskLabel } from '@/types/tasks/taskLabel.types';
import { ITaskPrioritiesGetResponse } from '@/types/apiModels/taskPrioritiesGetResponse.types';
import { ITaskStatusViewModel } from '@/types/tasks/taskStatusGetResponse.types';
import { ITaskPhase } from '@/types/tasks/taskPhase.types';
import { IProjectViewModel } from '@/types/project/projectViewModel.types';
import type { StatusCategoryOrder } from '@/types/project/status-category-order.types';
import { projectsApiService } from '@/api/projects/projects.api.service';
import { projectsApi } from '@/api/projects/projects.v1.api.service';
import { ICachedProjectAccess } from '@/types/project/project-access.types';
import { extractProjectAccess } from '@/utils/project-access.utils';
import logger from '@/utils/errorLogger';

interface TaskListState {
  projectId: string | null;
  project: IProjectViewModel | null;
  statusCategoryOrder: StatusCategoryOrder | null;
  projectLoading: boolean;
  /** Phase 3 — permissions keyed by project id so A→B never reuses A's PM controls. */
  permissionsByProjectId: Record<string, ICachedProjectAccess>;
  columns: ITaskListColumn[];
  members: ITeamMemberViewModel[];
  activeMembers: [];
  labels: ITaskLabel[];
  statuses: ITaskStatusViewModel[];
  priorities: ITaskPrioritiesGetResponse[];
  phases: ITaskPhase[];
  groups: ITaskListGroup[];
  isSubtasksIncluded: boolean;
  selectedTasks: IProjectTask[];
  isLoading: boolean;
  error: string | null;
  importTaskTemplateDrawerOpen: boolean;
  createTaskTemplateDrawerOpen: boolean;
  projectView: 'list' | 'kanban';
  refreshTimestamp: string | null;
}

const cacheAccessFromProject = (
  state: TaskListState,
  project: IProjectViewModel | null | undefined
) => {
  if (!project?.id) return;
  const access = extractProjectAccess(project);
  if (access) {
    state.permissionsByProjectId[project.id] = access;
  }
};

const initialState: TaskListState = {
  projectId: null,
  project: null,
  statusCategoryOrder: null,
  projectLoading: false,
  permissionsByProjectId: {},
  activeMembers: [],
  columns: [],
  members: [],
  labels: [],
  statuses: [],
  priorities: [],
  phases: [],
  groups: [],
  isSubtasksIncluded: false,
  selectedTasks: [],
  isLoading: false,
  error: null,
  importTaskTemplateDrawerOpen: false,
  createTaskTemplateDrawerOpen: false,
  projectView: 'list',
  refreshTimestamp: null,
};

export const getProject = createAsyncThunk(
  'project/getProject',
  async (projectId: string, { rejectWithValue, dispatch, getState }) => {
    try {
      const cachedProjectQuery = projectsApi.endpoints.getProject.select(projectId)(
        getState() as RootState
      );
      const isFreshPrefetch =
        cachedProjectQuery.status === 'fulfilled' &&
        !!cachedProjectQuery.fulfilledTimeStamp &&
        Date.now() - cachedProjectQuery.fulfilledTimeStamp < 5000;

      if (isFreshPrefetch && cachedProjectQuery.data?.body) {
        return cachedProjectQuery.data.body;
      }

      // Initiating the same RTK Query endpoint joins an in-flight hover prefetch
      // and refreshes stale cache entries through the same request path.
      const shouldForceRefetch =
        cachedProjectQuery.status === 'fulfilled' || cachedProjectQuery.status === 'rejected';
      const querySubscription = dispatch(
        projectsApi.endpoints.getProject.initiate(projectId, {
          subscribe: true,
          forceRefetch: shouldForceRefetch,
        })
      );
      try {
        const response = await querySubscription.unwrap();
        return response.body;
      } finally {
        querySubscription.unsubscribe();
      }
    } catch (error) {
      const queryError = error as {
        status?: unknown;
        data?: { message?: string };
        message?: string;
      };
      const statusCode = typeof queryError.status === 'number' ? queryError.status : 500;
      const message =
        queryError.data?.message ||
        (statusCode === 403
          ? 'You do not have permission to access this project'
          : (error instanceof Error ? error.message : queryError.message) ||
            'Failed to fetch project');

      // Check if it's a 403 Forbidden error (no access to project)
      if (statusCode === 403) {
        return rejectWithValue({
          message: message || 'You do not have permission to access this project',
          statusCode: 403,
        });
      }
      return rejectWithValue({
        message,
        statusCode,
      });
    }
  }
);

interface SaveStatusCategoryOrderRequest {
  projectId: string;
  categoryOrder: StatusCategoryOrder;
}

interface StatusCategoryOrderResult {
  projectId: string;
  categoryOrder: StatusCategoryOrder;
}

export const saveStatusCategoryOrder = createAsyncThunk<
  StatusCategoryOrderResult,
  SaveStatusCategoryOrderRequest,
  { rejectValue: string }
>('project/saveStatusCategoryOrder', async ({ projectId, categoryOrder }, { dispatch, rejectWithValue }) => {
  try {
    const response = await projectsApiService.saveStatusCategoryOrder(projectId, categoryOrder);
    dispatch(
      projectsApi.util.updateQueryData('getProject', projectId, draft => {
        if (draft?.body) {
          draft.body.status_category_order = response.body.category_order;
        }
      })
    );
    dispatch(projectsApi.util.invalidateTags([{ type: 'Projects', id: projectId }]));
    return { projectId, categoryOrder: response.body.category_order };
  } catch (error) {
    logger.error('Save Status Category Order', error);
    return rejectWithValue(
      error instanceof Error ? error.message : 'Failed to save status category order'
    );
  }
});

export const resetStatusCategoryOrder = createAsyncThunk<
  StatusCategoryOrderResult,
  string,
  { rejectValue: string }
>('project/resetStatusCategoryOrder', async (projectId, { dispatch, rejectWithValue }) => {
  try {
    const response = await projectsApiService.resetStatusCategoryOrder(projectId);
    dispatch(
      projectsApi.util.updateQueryData('getProject', projectId, draft => {
        if (draft?.body) {
          draft.body.status_category_order = response.body.category_order;
        }
      })
    );
    dispatch(projectsApi.util.invalidateTags([{ type: 'Projects', id: projectId }]));
    return { projectId, categoryOrder: response.body.category_order };
  } catch (error) {
    logger.error('Reset Status Category Order', error);
    return rejectWithValue(
      error instanceof Error ? error.message : 'Failed to reset status category order'
    );
  }
});

const projectSlice = createSlice({
  name: 'project',
  initialState,
  reducers: {
    setProjectId: (state, action: PayloadAction<string | null>) => {
      if (state.projectId !== action.payload) {
        state.statusCategoryOrder = null;
      }
      state.projectId = action.payload;
    },
    setProject: (state, action: PayloadAction<IProjectViewModel>) => {
      state.project = action.payload;
      state.statusCategoryOrder = action.payload.status_category_order ?? null;
      cacheAccessFromProject(state, action.payload);
    },
    mergeProject: (state, action: PayloadAction<Partial<IProjectViewModel>>) => {
      if (state.project) {
        state.project = { ...state.project, ...action.payload };
      } else {
        state.project = action.payload as IProjectViewModel;
      }
      if (action.payload.status_category_order !== undefined) {
        state.statusCategoryOrder = action.payload.status_category_order;
      }
      cacheAccessFromProject(state, state.project);
    },
    setStatusCategoryOrder: (state, action: PayloadAction<StatusCategoryOrder>) => {
      state.statusCategoryOrder = action.payload;
      if (state.project) {
        state.project.status_category_order = action.payload;
      }
    },
    cacheProjectAccess: (
      state,
      action: PayloadAction<{ projectId: string; access: ICachedProjectAccess }>
    ) => {
      state.permissionsByProjectId[action.payload.projectId] = action.payload.access;
    },
    clearProjectAccessCache: state => {
      state.permissionsByProjectId = {};
    },
    clearProjectAccessForId: (state, action: PayloadAction<string>) => {
      delete state.permissionsByProjectId[action.payload];
    },
    setColumns: (state, action: PayloadAction<ITaskListColumn[]>) => {
      state.columns = action.payload;
    },
    setMembers: (state, action: PayloadAction<ITeamMemberViewModel[]>) => {
      state.members = action.payload;
    },
    setLabels: (state, action: PayloadAction<ITaskLabel[]>) => {
      state.labels = action.payload;
    },
    setStatuses: (state, action: PayloadAction<ITaskStatusViewModel[]>) => {
      state.statuses = action.payload;
    },
    setPriorities: (state, action: PayloadAction<ITaskPrioritiesGetResponse[]>) => {
      state.priorities = action.payload;
    },
    setPhases: (state, action: PayloadAction<ITaskPhase[]>) => {
      state.phases = action.payload;
    },
    setGroups: (state, action: PayloadAction<ITaskListGroup[]>) => {
      state.groups = action.payload;
    },
    setSubtasksIncluded: (state, action: PayloadAction<boolean>) => {
      state.isSubtasksIncluded = action.payload;
    },
    setSelectedTasks: (state, action: PayloadAction<IProjectTask[]>) => {
      state.selectedTasks = action.payload;
    },
    setActiveMembers: (state, action: PayloadAction<[]>) => {
      state.activeMembers = action.payload;
    },
    setImportTaskTemplateDrawerOpen: (state, action: PayloadAction<boolean>) => {
      state.importTaskTemplateDrawerOpen = action.payload;
    },
    setCreateTaskTemplateDrawerOpen: (state, action: PayloadAction<boolean>) => {
      state.createTaskTemplateDrawerOpen = action.payload;
    },
    updatePhaseLabel: (state, action: PayloadAction<string>) => {
      if (state.project) {
        state.project.phase_label = action.payload;
      }
    },
    /** Project settings warn before a client change that would withdraw something. Hiding keeps what was shared. */
    clientSharingChanged: (
      state,
      action: PayloadAction<{ projectId: string; portalEnabled?: boolean }>
    ) => {
      const { projectId, portalEnabled } = action.payload;
      if (state.project?.id !== projectId) return;
      state.project.client_portal_has_sharing = true;
      if (portalEnabled !== undefined) state.project.client_portal_enabled = portalEnabled;
    },
    updateProjectCurrency: (state, action: PayloadAction<string>) => {
      if (state.project) {
        state.project.currency = action.payload;
      }
    },
    addTask: (
      state,
      action: PayloadAction<{ task: IProjectTask; groupId: string; insert?: boolean }>
    ) => {
      const { task, groupId, insert = false } = action.payload;
      const group = state.groups.find(g => g.id === groupId);

      if (!group || !task.id) return;

      if (task.parent_task_id) {
        const parentTask = group.tasks.find(t => t.id === task.parent_task_id);
        if (parentTask) {
          parentTask.sub_tasks_count = (parentTask.sub_tasks_count || 0) + 1;
          if (!parentTask.sub_tasks) parentTask.sub_tasks = [];
          parentTask.sub_tasks.push(task);

          // Add subtask to the main tasks array if subtasks are included
          if (state.isSubtasksIncluded) {
            const parentIndex = group.tasks.indexOf(parentTask);
            if (parentIndex !== -1) {
              group.tasks.splice(parentIndex + 1, 0, task);
            }
          }
        }
      } else {
        insert ? group.tasks.unshift(task) : group.tasks.push(task);
      }
    },
    deleteTask: (state, action: PayloadAction<{ taskId: string; index?: number }>) => {
      const { taskId, index } = action.payload;

      for (const group of state.groups) {
        const taskIndex = index ?? group.tasks.findIndex(t => t.id === taskId);
        if (taskIndex === -1) continue;

        const task = group.tasks[taskIndex];

        if (task.is_sub_task) {
          const parentTask = group.tasks.find(t => t.id === task.parent_task_id);
          if (parentTask?.sub_tasks) {
            const subTaskIndex = parentTask.sub_tasks.findIndex(t => t.id === task.id);
            if (subTaskIndex !== -1) {
              parentTask.sub_tasks_count = Math.max((parentTask.sub_tasks_count || 0) - 1, 0);
              parentTask.sub_tasks.splice(subTaskIndex, 1);
            }
          }
        } else {
          group.tasks.splice(taskIndex, 1);
        }
        break;
      }
    },
    reset: () => initialState,
    setRefreshTimestamp: state => {
      state.refreshTimestamp = new Date().getTime().toString();
    },
    setProjectView: (state, action: PayloadAction<'list' | 'kanban'>) => {
      state.projectView = action.payload;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(getProject.pending, state => {
        state.projectLoading = true;
        state.error = null;
      })
      .addCase(getProject.fulfilled, (state, action) => {
        state.projectLoading = false;
        state.project = action.payload;
        if (state.projectId === action.meta.arg) {
          state.statusCategoryOrder = action.payload.status_category_order ?? null;
        }
        cacheAccessFromProject(state, action.payload);
      })
      .addCase(getProject.rejected, (state, action) => {
        state.projectLoading = false;
        const payload = action.payload as { message: string; statusCode?: number } | undefined;
        state.error = payload?.message || 'Failed to fetch project';
      })
      .addCase(saveStatusCategoryOrder.fulfilled, (state, action) => {
        if (state.projectId !== action.payload.projectId) return;
        state.statusCategoryOrder = action.payload.categoryOrder;
        if (state.project?.id === action.payload.projectId) {
          state.project.status_category_order = action.payload.categoryOrder;
        }
      })
      .addCase(resetStatusCategoryOrder.fulfilled, (state, action) => {
        if (state.projectId !== action.payload.projectId) return;
        state.statusCategoryOrder = action.payload.categoryOrder;
        if (state.project?.id === action.payload.projectId) {
          state.project.status_category_order = action.payload.categoryOrder;
        }
      });
  },
});

export const {
  setProjectId,
  setProject,
  setStatusCategoryOrder,
  mergeProject,
  cacheProjectAccess,
  clearProjectAccessCache,
  clearProjectAccessForId,
  setColumns,
  setMembers,
  setLabels,
  setStatuses,
  setPriorities,
  setPhases,
  setGroups,
  setSubtasksIncluded,
  setSelectedTasks,
  setActiveMembers,
  addTask,
  deleteTask,
  reset,
  setImportTaskTemplateDrawerOpen,
  setCreateTaskTemplateDrawerOpen,
  setProjectView,
  updatePhaseLabel,
  setRefreshTimestamp,
  clientSharingChanged,
  updateProjectCurrency,
} = projectSlice.actions;

const EMPTY_STATUS_CATEGORY_ORDER: StatusCategoryOrder = [];

export const selectEffectiveStatusCategoryOrder = (
  state: Pick<RootState, 'projectReducer'>
): StatusCategoryOrder => {
  const { projectId, project, statusCategoryOrder } = state.projectReducer;
  if (statusCategoryOrder) return statusCategoryOrder;
  // The project API resolves the system default because category IDs are database-specific.
  if (project?.id === projectId && project.status_category_order) {
    return project.status_category_order;
  }
  return EMPTY_STATUS_CATEGORY_ORDER;
};

export default projectSlice.reducer;
