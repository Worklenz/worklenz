import {
  createSlice,
  createEntityAdapter,
  PayloadAction,
  createAsyncThunk,
  EntityState,
  EntityId,
  createSelector,
} from '@reduxjs/toolkit';
import {
  Task,
  TaskManagementState,
  TaskGroup,
  TaskGrouping,
  getSortOrderField,
  DuplicateTask,
} from '@/types/task-management.types';
import { ITaskListColumn } from '@/types/tasks/taskList.types';
import { ITaskAttachmentViewModel } from '@/types/tasks/task-attachment-view-model';
import { RootState } from '@/app/store';
import {
  tasksApiService,
  ITaskListConfigV2,
  ITaskListV3Response,
} from '@/api/tasks/tasks.api.service';
import duplicateTaskApiService from '@/api/tasks/task-duplicate.api.service';
import { toQuickFiltersParam } from '@/features/projects/singleProject/quick-filters/software-quick-filters.slice';
import { tasksCustomColumnsService } from '@/api/tasks/tasks-custom-columns.service';
import logger from '@/utils/errorLogger';
import { DEFAULT_TASK_NAME } from '@/shared/constants';
import { InlineMember } from '@/types/teamMembers/inlineMember.types';
import { IDuplicateOptions } from '@/types/tasks/task-duplicate.types';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { resolveTaskProgress } from './task-progress';

// Helper function to safely convert time values
const convertTimeValue = (value: any): number => {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const parsed = parseFloat(value);
    return isNaN(parsed) ? 0 : parsed;
  }
  if (typeof value === 'object' && value !== null) {
    // Handle time objects like {hours: 2, minutes: 30}
    if ('hours' in value || 'minutes' in value) {
      const hours = Number(value.hours || 0);
      const minutes = Number(value.minutes || 0);
      return hours + minutes / 60;
    }
  }
  return 0;
};

export enum IGroupBy {
  STATUS = 'status',
  PRIORITY = 'priority',
  PHASE = 'phase',
  MEMBERS = 'members',
}

// Entity adapter for normalized state
const tasksAdapter = createEntityAdapter<Task>();

const applyTaskGroupingValue = (
  task: Task | undefined,
  grouping: string | undefined,
  groupId: string
) => {
  if (!task) return;

  switch (grouping) {
    case IGroupBy.STATUS:
      task.status = groupId;
      break;
    case IGroupBy.PRIORITY:
      task.priority = groupId;
      break;
    case IGroupBy.PHASE:
      task.phase = groupId;
      break;
    default:
      break;
  }
};


// Get the initial state from the adapter
const initialState: TaskManagementState = {
  ids: [],
  entities: {},
  loading: false,
  error: null,
  loadedProjectId: null,
  latestTasksRequestId: null,
  groups: [],
  grouping: undefined,
  selectedPriorities: [],
  search: '',
  archived: false,
  /** Sprints tab: include archived done work that remains on completed sprints. */
  includeArchived: false,
  loadingSubtasks: {},
  // Add column-related state
  loadingColumns: false,
  columns: [],
  customColumns: [],
  // Add sort-related state
  sortField: '',
  sortOrder: 'ASC',
  isOpenDuplicateTaskModal: false,
  duplicateTask: {},
};

// Async thunk to fetch tasks from API
export const fetchTasks = createAsyncThunk(
  'taskManagement/fetchTasks',
  async (projectId: string, { rejectWithValue, getState }) => {
    try {
      const state = getState() as RootState;
      const currentGrouping = state.grouping.currentGrouping;

      const config: ITaskListConfigV2 = {
        id: projectId,
        archived: false,
        group: currentGrouping || '',
        field: '',
        order: '',
        search: '',
        statuses: '',
        members: '',
        projects: '',
        isSubtasksInclude: false,
        labels: '',
        priorities: '',
      };

      const response = await tasksApiService.getTaskList(config);

      // Helper function to safely convert time values
      const convertTimeValue = (value: any): number => {
        if (typeof value === 'number') return value;
        if (typeof value === 'string') {
          const parsed = parseFloat(value);
          return isNaN(parsed) ? 0 : parsed;
        }
        if (typeof value === 'object' && value !== null) {
          // Handle time objects like {hours: 2, minutes: 30}
          if ('hours' in value || 'minutes' in value) {
            const hours = Number(value.hours || 0);
            const minutes = Number(value.minutes || 0);
            return hours + minutes / 60;
          }
        }
        return 0;
      };

      // Create a mapping from status IDs to group names
      const statusIdToNameMap: Record<string, string> = {};
      const priorityIdToNameMap: Record<string, string> = {};

      response.body.forEach((group: any) => {
        statusIdToNameMap[group.id] = group.name.toLowerCase();
      });

      // For priority mapping, we need to get priority names from the tasks themselves
      // Since the API doesn't provide priority names in the group structure
      response.body.forEach((group: any) => {
        group.tasks.forEach((task: any) => {
          // Map priority value to name (this is an assumption based on common patterns)
          if (task.priority_value !== undefined) {
            switch (task.priority_value) {
              case 0:
                priorityIdToNameMap[task.priority] = 'low';
                break;
              case 1:
                priorityIdToNameMap[task.priority] = 'medium';
                break;
              case 2:
                priorityIdToNameMap[task.priority] = 'high';
                break;
              case 3:
                priorityIdToNameMap[task.priority] = 'critical';
                break;
              default:
                priorityIdToNameMap[task.priority] = 'medium';
            }
          }
        });
      });

      // Transform the API response to our Task type
      const tasks: Task[] = response.body.flatMap((group: any) =>
        group.tasks.map((task: any) => {
          const taskTitle = decodeHtmlEntities(task.title || task.name).trim();

          return {
            id: task.id,
            task_key: task.task_key || '',
            title: taskTitle || DEFAULT_TASK_NAME,
            description: task.description || '',
            status: statusIdToNameMap[task.status] || 'todo',
            priority: priorityIdToNameMap[task.priority] || 'medium',
            phase: task.phase_name || 'Development',
            progress: typeof task.complete_ratio === 'number' ? task.complete_ratio : 0,
            // Handle both string-ID arrays (REST) and object arrays (socket acks)
            // to avoid producing `[undefined, ...]` which breaks downstream filters.
            assignees: (Array.isArray(task.assignees) ? task.assignees : [])
              .map((a: any) => (typeof a === 'string' ? a : a?.team_member_id))
              .filter((id: unknown): id is string => Boolean(id)),
            assignee_names: task.assignee_names || task.names || [],
            labels:
              task.labels?.map((l: any) => ({
                id: l.id || l.label_id,
                name: l.name,
                color: l.color || '#1890ff',
                end: l.end,
                names: l.names,
              })) || [],
            dueDate: task.dueDate,
            startDate: task.startDate,
            completedAt: task.completedAt || task.completed_at || undefined,
            timeTracking: {
              estimated: convertTimeValue(task.total_time),
              logged: convertTimeValue(task.time_spent),
            },
            customFields: {},
            createdAt: task.createdAt || task.created_at || new Date().toISOString(),
            updatedAt: task.updatedAt || task.updated_at || new Date().toISOString(),
            created_at: task.createdAt || task.created_at || new Date().toISOString(),
            updated_at: task.updatedAt || task.updated_at || new Date().toISOString(),
            completed_at: task.completedAt || task.completed_at || undefined,
            order: typeof task.sort_order === 'number' ? task.sort_order : 0,
            // Ensure all Task properties are mapped, even if undefined in API response
            sub_tasks: task.sub_tasks || [],
            sub_tasks_count: task.sub_tasks_count || 0,
            show_sub_tasks: task.show_sub_tasks || false,
            parent_task_id: task.parent_task_id || undefined,
            weight: task.weight || 0,
            color: task.color || undefined,
            statusColor: task.statusColor || undefined,
            priorityColor: task.priorityColor || undefined,
            comments_count: task.comments_count || 0,
            attachments_count: task.attachments_count || 0,
            attachments: task.attachments || [],
            latest_comment_id: task.latest_comment_id || null,
            latest_comment: task.latest_comment || null,
            latest_comment_at: task.latest_comment_at || null,
            latest_comment_author: task.latest_comment_author || null,
            has_dependencies: task.has_dependencies || false,
            has_subscribers: task.has_subscribers || false,
            schedule_id: task.schedule_id || null,
            reporter: task.reporter || undefined,
          };
        })
      );

      return tasks;
    } catch (error) {
      logger.error('Fetch Tasks', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to fetch tasks');
    }
  }
);

// New V3 fetch that minimizes frontend processing
export const fetchTasksV3 = createAsyncThunk(
  'taskManagement/fetchTasksV3',
  async (arg: string | { projectId: string; silent?: boolean }, { rejectWithValue, getState }) => {
    const projectId = typeof arg === 'string' ? arg : arg.projectId; try {
      const state = getState() as RootState;
      const currentGrouping = state.grouping.currentGrouping;

      // Get selected labels from taskReducer
      const selectedLabels = state.taskReducer.labels
        .filter((l: any) => l.selected && l.id)
        .map((l: any) => l.id)
        .join(' ');

      // Get selected assignees from taskReducer
      const selectedAssignees = state.taskReducer.taskAssignees
        .filter((m: any) => m.selected && m.id)
        .map((m: any) => m.id)
        .join(' ');

      // Get selected priorities from taskReducer
      const selectedPriorities = state.taskReducer.priorities.join(' ');

      // Get selected statuses from taskReducer
      const selectedStatuses = state.taskReducer.statuses.map((s: any) => s.id || '').join(' ');

      // Get selected phases from taskReducer
      const selectedPhases = state.taskReducer.phases.join(' ');

      // Get search value from taskManagement slice
      const searchValue = state.taskManagement.search || '';

      // Get archived state from task management slice
      const archivedState = state.taskManagement.archived;

      // Get sort state from task management slice
      const sortField = state.taskManagement.sortField;
      const sortOrder = state.taskManagement.sortOrder;

      // Only fetch the heavier per-task data used by visible list columns.
      // Comment and attachment counts remain in the response for task indicators.
      const visibleFieldKeys = new Set(
        (state.taskManagementFields?.fields || [])
          .filter(field => field.visible)
          .map(field => field.key)
      );
      const visibleCustomColumns = state.taskManagement.customColumns.filter(
        column => column.pinned
      );
      const visibleCustomColumnIds = visibleCustomColumns
        .map(column => column.id)
        .filter((id): id is string => Boolean(id));

      const config: ITaskListConfigV2 = {
        id: projectId,
        archived: archivedState,
        include_archived: state.taskManagement.includeArchived || undefined,
        group: currentGrouping || '',
        category_order: currentGrouping === 'status',
        field: sortField,
        order: sortOrder,
        search: searchValue,
        statuses: selectedStatuses,
        phases: selectedPhases,
        epics: state.epicsReducer.filterEpicId,
        quick_filters: toQuickFiltersParam(state.softwareQuickFiltersReducer.active),
        members: selectedAssignees,
        projects: '',
        isSubtasksInclude: false,
        labels: selectedLabels,
        priorities: selectedPriorities,
        customColumns: visibleCustomColumns.length > 0,
        custom_column_ids:
          visibleCustomColumnIds.length === visibleCustomColumns.length &&
          visibleCustomColumnIds.length > 0
            ? visibleCustomColumnIds.join(',')
            : undefined,
        include_attachments: visibleFieldKeys.has('ATTACHMENTS'),
        include_latest_comment: visibleFieldKeys.has('COMMENTS'),
        group_tasks: false,
      };

      const response = await tasksApiService.getTaskListV3(config);

      const normalizeTask = (task: any): Task => {
        const now = new Date().toISOString();
        const taskTitle = decodeHtmlEntities(task.title || task.name).trim();
        const calculatedProgress = resolveTaskProgress(task);

        const transformedTask: Task = {
          id: task.id,
          task_key: task.task_key || task.key || '',
          title: taskTitle || DEFAULT_TASK_NAME,
          name: taskTitle || DEFAULT_TASK_NAME,
          description: task.description || '',
          // Handle status name from backend; status_id is a UUID and not a valid status name, so don't fall back to it
          status: task.status || task.status_name || 'todo',
          priority: task.priority || 'medium',
          phase: task.phase_id || task.phase || '', // Use phase_id if available, fall back to phase field
          epic_id: task.epic_id || null,
          story_points: task.story_points ?? null,
          is_blocked: task.is_blocked === true,
          issue_type: task.issue_type ?? 'task',
          progress: calculatedProgress, // Use recalculated progress
          complete_ratio: calculatedProgress, // Update complete_ratio as well
          progress_value: calculatedProgress, // Update progress_value as well
          // getTasksV3 already returns `assignees` as an array of team-member ID
          // strings. Handle both that shape and the object shape (socket acks) so
          // we never produce `[undefined, ...]` — which would make `length > 0`
          // while every entry is invalid, silently blocking the assignee_names
          // fallback in AssigneesColumn / useTaskRowState.
          assignees: (Array.isArray(task.assignees) ? task.assignees : [])
            .map((a: any) => (typeof a === 'string' ? a : a?.team_member_id))
            .filter((id: unknown): id is string => Boolean(id)),
          assignee_names: task.assignee_names || task.names || [],
          labels:
            task.labels?.map(
              (l: {
                id: string;
                label_id: string;
                name: string;
                color: string;
                end: boolean;
                names: string[];
              }) => ({
                id: l.id || l.label_id,
                name: l.name,
                color: l.color || '#1890ff',
                end: l.end,
                names: l.names,
              })
            ) || [],
          all_labels:
            task.all_labels?.map(
              (l: { id: string; label_id: string; name: string; color_code: string }) => ({
                id: l.id || l.label_id,
                name: l.name,
                color_code: l.color_code || '#1890ff',
              })
            ) || [],
          dueDate: task.dueDate,
          startDate: task.startDate,
          due_time: task.due_time || null,
          completedAt: task.completedAt || task.completed_at || undefined,
          timeTracking: {
            estimated: task.timeTracking?.estimated || 0,
            logged: task.timeTracking?.logged || 0,
          },
          custom_column_values: task.custom_column_values || {},
          createdAt: task.createdAt || task.created_at || now,
          updatedAt: task.updatedAt || task.updated_at || now,
          created_at: task.createdAt || task.created_at || now,
          updated_at: task.updatedAt || task.updated_at || now,
          completed_at: task.completedAt || task.completed_at || undefined,
          order: typeof task.sort_order === 'number' ? task.sort_order : 0,
          sub_tasks: (task.sub_tasks || []).map((subtask: any) => normalizeTask(subtask)),
          sub_tasks_count: task.sub_tasks_count || 0,
          // Auto-expand tasks that have filtered children (descendants matching the filter)
          show_sub_tasks: task.show_sub_tasks || task.has_filtered_children || false,
          has_filtered_children: task.has_filtered_children || false,
          parent_task_id: task.parent_task_id || undefined,
          parent_task_container_id: task.parent_task_container_id || undefined,
          parent_task_name: task.parent_task_name || null,
          parent_task_key: task.parent_task_key || null,
          parent_is_subtask: !!task.parent_is_subtask,
          is_parent_container: !!task.is_parent_container,
          parent_task_not_archived: !!task.parent_task_not_archived,
          weight: task.weight || 0,
          color: task.color || undefined,
          statusColor: task.statusColor || undefined,
          priorityColor: task.priorityColor || undefined,
          comments_count: task.comments_count || 0,
          attachments_count: task.attachments_count || 0,
          attachments: task.attachments || [],
          latest_comment_id: task.latest_comment_id || null,
          latest_comment: task.latest_comment || null,
          latest_comment_at: task.latest_comment_at || null,
          latest_comment_author: task.latest_comment_author || null,
          has_dependencies: task.has_dependencies || false,
          has_subscribers: task.has_subscribers || false,
          schedule_id: task.schedule_id || null,
          reporter: task.reporter || undefined,
        };

        return transformedTask;
      };

      const tasks: Task[] = response.body.allTasks.map((task: any) => normalizeTask(task));

      const flattenedTasks: Task[] = [];
      const visitTask = (currentTask: Task) => {
        flattenedTasks.push(currentTask);
        (currentTask.sub_tasks || []).forEach(visitTask);
      };
      tasks.forEach(visitTask);

      return {
        allTasks: flattenedTasks,
        groups: response.body.groups,
        grouping: response.body.grouping,
        totalTasks: response.body.totalTasks,
      };
    } catch (error) {
      logger.error('Fetch Tasks V3', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to fetch tasks V3');
    }
  }
);

// Refresh task progress separately to avoid slowing down initial load
export const fetchSubTasks = createAsyncThunk(
  'taskManagement/fetchSubTasks',
  async (
    {
      taskId,
      projectId,
      parentTaskIdForQuery,
    }: { taskId: string; projectId: string; parentTaskIdForQuery?: string },
    { rejectWithValue, getState }
  ) => {
    try {
      const state = getState() as RootState;
      const currentGrouping = state.grouping.currentGrouping;

      // Get active filters from taskReducer (same as fetchTasksV3)
      const selectedLabels = state.taskReducer.labels
        .filter((l: any) => l.selected && l.id)
        .map((l: any) => l.id)
        .join(' ');

      const selectedAssignees = state.taskReducer.taskAssignees
        .filter((m: any) => m.selected && m.id)
        .map((m: any) => m.id)
        .join(' ');

      const selectedPriorities = state.taskReducer.priorities.join(' ');
      const selectedStatuses = state.taskReducer.statuses.map((s: any) => s.id || '').join(' ');
      const selectedPhases = state.taskReducer.phases.join(' ');

      // Get search value from taskManagement slice
      const searchValue = state.taskManagement.search || '';
      const archivedState = state.taskManagement.archived;

      const config: ITaskListConfigV2 = {
        id: projectId,
        archived: archivedState,
        group: currentGrouping || '',
        field: '',
        order: '',
        search: searchValue,
        statuses: selectedStatuses,
        phases: selectedPhases,
        members: selectedAssignees,
        projects: '',
        isSubtasksInclude: false,
        labels: selectedLabels,
        priorities: selectedPriorities,
        parent_task: parentTaskIdForQuery || taskId,
      };

      const response = await tasksApiService.getTaskListV3(config);
      return { parentTaskId: taskId, subtasks: response.body.allTasks };
    } catch (error) {
      logger.error('Fetch Sub Tasks', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to fetch sub tasks');
    }
  }
);

export const refreshTaskProgress = createAsyncThunk(
  'taskManagement/refreshTaskProgress',
  async (projectId: string, { rejectWithValue }) => {
    try {
      const response = await tasksApiService.refreshTaskProgress(projectId);
      return response.body;
    } catch (error) {
      logger.error('Refresh Task Progress', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to refresh task progress');
    }
  }
);

export const duplicateTask = createAsyncThunk(
  'taskManagement/duplicateTask',
  async (
    {
      projectId,
      taskId,
      duplicateOptions,
      destinationProjectId,
      confirmProjectDifferences,
    }: {
      projectId: string;
      taskId: string;
      duplicateOptions: IDuplicateOptions;
      destinationProjectId?: string;
      confirmProjectDifferences?: boolean;
    },
    { rejectWithValue }
  ) => {
    try {
      const response = await duplicateTaskApiService.duplicate({
        task_id: taskId,
        project_id: projectId,
        destination_project_id: destinationProjectId,
        confirm_project_differences: confirmProjectDifferences,
        options: duplicateOptions,
      });
      return response;
    } catch (error) {
      logger.error('Failed to duplicate task', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to duplicate task');
    }
  }
);

// Async thunk to reorder tasks with API call
export const reorderTasksWithAPI = createAsyncThunk(
  'taskManagement/reorderTasksWithAPI',
  async (
    { taskIds, newOrder, projectId }: { taskIds: string[]; newOrder: number[]; projectId: string },
    { rejectWithValue }
  ) => {
    try {
      // Make API call to update task order
      const response = await tasksApiService.reorderTasks({
        taskIds,
        newOrder,
        projectId,
      });

      if (response.done) {
        return { taskIds, newOrder };
      } else {
        return rejectWithValue('Failed to reorder tasks');
      }
    } catch (error) {
      logger.error('Reorder Tasks API Error:', error);
      return rejectWithValue('Failed to reorder tasks');
    }
  }
);

// Async thunk to move task between groups with API call
export const moveTaskToGroupWithAPI = createAsyncThunk(
  'taskManagement/moveTaskToGroupWithAPI',
  async (
    {
      taskId,
      groupType,
      groupValue,
      projectId,
    }: {
      taskId: string;
      groupType: 'status' | 'priority' | 'phase';
      groupValue: string;
      projectId: string;
    },
    { rejectWithValue }
  ) => {
    try {
      // Make API call to update task group
      const response = await tasksApiService.updateTaskGroup({
        taskId,
        groupType,
        groupValue,
        projectId,
      });

      if (response.done) {
        return { taskId, groupType, groupValue };
      } else {
        return rejectWithValue('Failed to move task');
      }
    } catch (error) {
      logger.error('Move Task API Error:', error);
      return rejectWithValue('Failed to move task');
    }
  }
);

// Add action to update task with subtasks
export const updateTaskWithSubtasks = createAsyncThunk(
  'taskManagement/updateTaskWithSubtasks',
  async ({ taskId, subtasks }: { taskId: string; subtasks: any[] }, { getState }) => {
    return { taskId, subtasks };
  }
);

// Add async thunk to fetch task list columns
export const fetchTaskListColumns = createAsyncThunk(
  'taskManagement/fetchTaskListColumns',
  async (projectId: string, { dispatch }) => {
    const [standardColumns, customColumnsAction] = await Promise.all([
      tasksApiService.fetchTaskListColumns(projectId),
      dispatch(fetchCustomColumns(projectId)),
    ]);

    // Extract the actual payload from the dispatched action
    // Use unwrap() or check if payload exists
    const customColumns = customColumnsAction.payload || [];

    return {
      standard: standardColumns.body,
      custom: Array.isArray(customColumns) ? customColumns : [],
    };
  }
);

// Add async thunk to fetch custom columns
export const fetchCustomColumns = createAsyncThunk(
  'taskManagement/fetchCustomColumns',
  async (projectId: string, { rejectWithValue }) => {
    try {
      const response = await tasksCustomColumnsService.getCustomColumns(projectId);
      return response.body;
    } catch (error) {
      logger.error('Fetch Custom Columns', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to fetch custom columns');
    }
  }
);

// Add async thunk to update column visibility
export const updateColumnVisibility = createAsyncThunk(
  'taskManagement/updateColumnVisibility',
  async (
    { projectId, item }: { projectId: string; item: ITaskListColumn },
    { rejectWithValue }
  ) => {
    try {
      const response = await tasksApiService.toggleColumnVisibility(projectId, item);
      return response.body;
    } catch (error) {
      logger.error('Update Column Visibility', error);
      if (error instanceof Error) {
        return rejectWithValue(error.message);
      }
      return rejectWithValue('Failed to update column visibility');
    }
  }
);

// Create the slice
const taskManagementSlice = createSlice({
  name: 'taskManagement',
  initialState,
  reducers: {
    setTasks: (state, action: PayloadAction<Task[]>) => {
      const tasks = action.payload;
      state.ids = tasks.map(task => task.id);
      state.entities = tasks.reduce(
        (acc, task) => {
          acc[task.id] = task;
          return acc;
        },
        {} as Record<string, Task>
      );
    },
    addTask: (state, action: PayloadAction<Task>) => {
      const task = action.payload;
      state.ids.push(task.id);
      state.entities[task.id] = task;
    },
    addTaskToGroup: (state, action: PayloadAction<{ task: Task; groupId: string }>) => {
      const { task, groupId } = action.payload;

      state.ids.push(task.id);
      state.entities[task.id] = task;
      let group = state.groups.find(g => g.id === groupId);

      // If group doesn't exist and it's "Unmapped", create it dynamically
      if (!group && groupId === 'Unmapped') {
        const unmappedGroup = {
          id: 'Unmapped',
          title: 'Unmapped',
          taskIds: [],
          type: 'phase' as const,
          color: '#fbc84c69',
          groupValue: 'Unmapped',
        };
        state.groups.push(unmappedGroup);
        group = unmappedGroup;
      }

      if (group) {
        group.taskIds.push(task.id);
      }
    },
    updateTask: (state, action: PayloadAction<Task>) => {
      const updatedTask = action.payload;
      const oldTask = state.entities[updatedTask.id];
      const previousStatus = oldTask?.status;

      tasksAdapter.upsertOne(state as EntityState<Task, string>, updatedTask);

      const isGroupedTask = state.groups.some(group => group.taskIds.includes(updatedTask.id));
      if (oldTask && isGroupedTask && state.grouping === IGroupBy.STATUS && previousStatus !== updatedTask.status) {
        state.groups.forEach(group => {
          group.taskIds = group.taskIds.filter(id => id !== updatedTask.id);
        });

        const newGroup = state.groups.find(
          group => group.id === updatedTask.status || group.groupValue === updatedTask.status
        );
        if (newGroup) {
          newGroup.taskIds.unshift(updatedTask.id);
        }
      }
    },
    deleteTask: (
      state,
      action: PayloadAction<string | { taskId: string; parentTaskId?: string }>
    ) => {
      // Handle both string and object payload
      const taskId = typeof action.payload === 'string' ? action.payload : action.payload.taskId;
      const parentTaskId =
        typeof action.payload === 'object' ? action.payload.parentTaskId : undefined;

      const task = state.entities[taskId];

      // Determine the parent task ID (from payload or from task entity)
      const actualParentTaskId = parentTaskId || task?.parent_task_id;

      // If this is a subtask, update the parent task
      if (actualParentTaskId) {
        const parent = state.entities[actualParentTaskId];
        if (parent) {
          // Remove from parent's sub_tasks array
          if (parent.sub_tasks) {
            parent.sub_tasks = parent.sub_tasks.filter(subtask => subtask.id !== taskId);
          }
          // Decrement parent's sub_tasks_count
          parent.sub_tasks_count = Math.max((parent.sub_tasks_count || 0) - 1, 0);
        }
      }

      // Fallback: remove from any parent/container that currently holds this task in sub_tasks.
      // This handles synthetic archived parent containers where parent_task_id may not match entity key.
      for (const entityId of Object.keys(state.entities)) {
        const candidateParent = state.entities[entityId];
        if (!candidateParent?.sub_tasks || candidateParent.sub_tasks.length === 0) continue;
        const before = candidateParent.sub_tasks.length;
        candidateParent.sub_tasks = candidateParent.sub_tasks.filter(
          subtask => subtask.id !== taskId
        );
        if (candidateParent.sub_tasks.length !== before) {
          candidateParent.sub_tasks_count = Math.max(candidateParent.sub_tasks.length, 0);
        }
      }
      // Delete the task from entities
      delete state.entities[taskId];
      state.ids = state.ids.filter(id => id !== taskId);
      state.groups = state.groups.map(group => ({
        ...group,
        taskIds: group.taskIds.filter(id => id !== taskId),
      }));
    },
    bulkUpdateTasks: (state, action: PayloadAction<Task[]>) => {
      action.payload.forEach(task => {
        state.entities[task.id] = task;
      });
    },
    bulkUpdateTaskStatuses: (
      state,
      action: PayloadAction<{ taskIds: string[]; statusId: string; updatedAt: string }>
    ) => {
      const { taskIds, statusId, updatedAt } = action.payload;
      const updatedTaskIds = taskIds.filter(taskId => state.entities[taskId]);

      updatedTaskIds.forEach(taskId => {
        const task = state.entities[taskId];
        if (task) {
          task.status = statusId;
          task.updatedAt = updatedAt;
          task.updated_at = updatedAt;
        }
      });

      if (state.grouping !== IGroupBy.STATUS) return;

      const groupedTaskIds = new Set(state.groups.flatMap(group => group.taskIds));
      const movedTaskIds = updatedTaskIds.filter(taskId => groupedTaskIds.has(taskId));

      state.groups.forEach(group => {
        group.taskIds = group.taskIds.filter(taskId => !movedTaskIds.includes(taskId));
      });

      const targetGroup = state.groups.find(
        group => group.id === statusId || group.groupValue === statusId
      );
      if (targetGroup) {
        targetGroup.taskIds.unshift(...movedTaskIds.reverse());
      }
    },
    bulkDeleteTasks: (state, action: PayloadAction<string[]>) => {
      const taskIds = action.payload;
      taskIds.forEach(taskId => {
        delete state.entities[taskId];
      });
      state.ids = state.ids.filter(id => !taskIds.includes(id));
      state.groups = state.groups.map(group => ({
        ...group,
        taskIds: group.taskIds.filter(id => !taskIds.includes(id)),
      }));
    },
    reorderTasks: (state, action: PayloadAction<{ taskIds: string[]; groupId: string }>) => {
      const { taskIds, groupId } = action.payload;
      const group = state.groups.find(g => g.id === groupId);
      if (group) {
        group.taskIds = taskIds;
      }
    },
    moveTaskToGroup: (state, action: PayloadAction<{ taskId: string; groupId: string }>) => {
      const { taskId, groupId } = action.payload;
      state.groups = state.groups.map(group => ({
        ...group,
        taskIds:
          group.id === groupId
            ? [...group.taskIds, taskId]
            : group.taskIds.filter(id => id !== taskId),
      }));
      applyTaskGroupingValue(state.entities[taskId], state.grouping, groupId);
    },
    moveTaskBetweenGroups: (
      state,
      action: PayloadAction<{
        taskId: string;
        sourceGroupId: string;
        targetGroupId: string;
      }>
    ) => {
      const { taskId, sourceGroupId, targetGroupId } = action.payload;
      state.groups = state.groups.map(group => ({
        ...group,
        taskIds:
          group.id === targetGroupId
            ? [taskId, ...group.taskIds]
            : group.id === sourceGroupId
              ? group.taskIds.filter(id => id !== taskId)
              : group.taskIds,
      }));
      applyTaskGroupingValue(state.entities[taskId], state.grouping, targetGroupId);
    },
    optimisticTaskMove: (
      state,
      action: PayloadAction<{
        taskId: string;
        sourceGroupId: string;
        targetGroupId: string;
      }>
    ) => {
      const { taskId, sourceGroupId, targetGroupId } = action.payload;
      state.groups = state.groups.map(group => ({
        ...group,
        taskIds:
          group.id === targetGroupId
            ? [taskId, ...group.taskIds]
            : group.id === sourceGroupId
              ? group.taskIds.filter(id => id !== taskId)
              : group.taskIds,
      }));
      applyTaskGroupingValue(state.entities[taskId], state.grouping, targetGroupId);
    },
    reorderTasksInGroup: (
      state,
      action: PayloadAction<{
        sourceTaskId: string;
        destinationTaskId: string;
        sourceGroupId: string;
        destinationGroupId: string;
      }>
    ) => {
      const { sourceTaskId, destinationTaskId, sourceGroupId, destinationGroupId } = action.payload;

      // Get a mutable copy of entities for updates
      const newEntities = { ...state.entities };

      const sourceTask = newEntities[sourceTaskId];
      const destinationTask = newEntities[destinationTaskId];

      if (!sourceTask || !destinationTask) return;

      if (sourceGroupId === destinationGroupId) {
        // Reordering within the same group
        const group = state.groups.find(g => g.id === sourceGroupId);
        if (group) {
          const newTasks = Array.from(group.taskIds);
          const sourceIndex = newTasks.indexOf(sourceTaskId);
          const destinationIndex = newTasks.indexOf(destinationTaskId);

          // Remove the task from its current position
          const [removed] = newTasks.splice(sourceIndex, 1);

          // Calculate the insertion index
          let insertIndex = destinationIndex;
          if (sourceIndex < destinationIndex) {
            // When dragging down, we need to insert after the destination
            insertIndex = destinationIndex;
          } else {
            // When dragging up, we insert before the destination
            insertIndex = destinationIndex;
          }

          newTasks.splice(insertIndex, 0, removed);
          group.taskIds = newTasks;

          // Update order for affected tasks using the appropriate sort field
          const sortField = getSortOrderField(state.grouping);
          newTasks.forEach((id, index) => {
            if (newEntities[id]) {
              newEntities[id] = { ...newEntities[id], [sortField]: index };
            }
          });
        }
      } else {
        // Moving between different groups
        const sourceGroup = state.groups.find(g => g.id === sourceGroupId);
        const destinationGroup = state.groups.find(g => g.id === destinationGroupId);

        if (sourceGroup && destinationGroup) {
          // Remove from source group
          sourceGroup.taskIds = sourceGroup.taskIds.filter(id => id !== sourceTaskId);

          // Add to destination group at the correct position relative to destinationTask
          const destinationIndex = destinationGroup.taskIds.indexOf(destinationTaskId);
          if (destinationIndex !== -1) {
            destinationGroup.taskIds.splice(destinationIndex, 0, sourceTaskId);
          } else {
            destinationGroup.taskIds.push(sourceTaskId); // Add to end if destination task not found
          }

          applyTaskGroupingValue(newEntities[sourceTaskId], state.grouping, destinationGroupId);

          // Update order for affected tasks in both groups using the appropriate sort field
          const sortField = getSortOrderField(state.grouping);
          sourceGroup.taskIds.forEach((id, index) => {
            if (newEntities[id]) newEntities[id] = { ...newEntities[id], [sortField]: index };
          });
          destinationGroup.taskIds.forEach((id, index) => {
            if (newEntities[id]) newEntities[id] = { ...newEntities[id], [sortField]: index };
          });
        }
      }

      // Update the state's entities after all modifications
      state.entities = newEntities;
    },
    // Optimistically convert an existing top-level task into a subtask of another task,
    // without waiting for a refetch. Used by ConvertToSubtaskDrawer so the UI updates
    // instantly instead of only reflecting the change after a page refresh.
    convertTaskToSubtask: (
      state,
      action: PayloadAction<{
        taskId: string;
        parentTaskId: string;
      }>
    ) => {
      const { taskId, parentTaskId } = action.payload;
      if (!taskId || !parentTaskId || taskId === parentTaskId) return;

      const task = state.entities[taskId];
      const parent = state.entities[parentTaskId];
      if (!task || !parent) return;

      // Remove the task from whichever group's top-level taskIds currently holds it
      // (this is what makes it disappear from the flat/top-level list immediately).
      state.groups.forEach(group => {
        if (group.taskIds.includes(taskId)) {
          group.taskIds = group.taskIds.filter(id => id !== taskId);
        }
      });

      // If the task was already a subtask of a different parent, detach it from that
      // parent's sub_tasks array first to avoid it appearing in two places.
      if (task.parent_task_id && task.parent_task_id !== parentTaskId) {
        const oldParent = state.entities[task.parent_task_id];
        if (oldParent?.sub_tasks) {
          const beforeLength = oldParent.sub_tasks.length;
          oldParent.sub_tasks = oldParent.sub_tasks.filter(st => st.id !== taskId);
          if (oldParent.sub_tasks.length !== beforeLength) {
            oldParent.sub_tasks_count = Math.max((oldParent.sub_tasks_count || 0) - 1, 0);
          }
        }
      }

      // Update the task's own parent linkage
      task.parent_task_id = parentTaskId;
      task.is_sub_task = true;

      // Attach (or refresh) the task inside the new parent's sub_tasks array
      if (!parent.sub_tasks) parent.sub_tasks = [];
      const existingIndex = parent.sub_tasks.findIndex(st => st.id === taskId);
      if (existingIndex !== -1) {
        parent.sub_tasks[existingIndex] = task;
      } else {
        parent.sub_tasks.push(task);
        parent.sub_tasks_count = (parent.sub_tasks_count || 0) + 1;
      }

      // Auto-expand the parent so the newly attached subtask is visible right away
      parent.show_sub_tasks = true;
    },
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.loading = action.payload;
    },
    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },
    setSelectedPriorities: (state, action: PayloadAction<string[]>) => {
      state.selectedPriorities = action.payload;
    },
    setSearch: (state, action: PayloadAction<string>) => {
      state.search = action.payload;
    },
    setArchived: (state, action: PayloadAction<boolean>) => {
      state.archived = action.payload;
    },
    setIncludeArchived: (state, action: PayloadAction<boolean>) => {
      state.includeArchived = action.payload;
    },
    setDuplicateTaskModalStatus: (state, action: PayloadAction<boolean>) => {
      state.isOpenDuplicateTaskModal = action.payload;
    },
    setDuplicateTask: (state, action: PayloadAction<DuplicateTask>) => {
      state.duplicateTask = action.payload;
    },
    toggleArchived: state => {
      state.archived = !state.archived;
    },
    setSortField: (state, action: PayloadAction<string>) => {
      state.sortField = action.payload;
    },
    setSortOrder: (state, action: PayloadAction<'ASC' | 'DESC'>) => {
      state.sortOrder = action.payload;
    },
    setSort: (state, action: PayloadAction<{ field: string; order: 'ASC' | 'DESC' }>) => {
      state.sortField = action.payload.field;
      state.sortOrder = action.payload.order;
    },
    resetTaskManagement: state => {
      state.loading = false;
      state.error = null;
      state.loadedProjectId = null;
      state.groups = [];
      state.grouping = undefined;
      state.selectedPriorities = [];
      state.search = '';
      state.archived = false;
      state.includeArchived = false;
      state.sortField = '';
      state.sortOrder = 'ASC';
      state.ids = [];
      state.entities = {};
    },
    toggleTaskExpansion: (state, action: PayloadAction<string>) => {
      const task = state.entities[action.payload];
      if (task) {
        task.show_sub_tasks = !task.show_sub_tasks;
      }
    },
    addSubtaskToParent: (state, action: PayloadAction<{ parentId: string; subtask: Task }>) => {
      const { parentId, subtask } = action.payload;
      const parent = state.entities[parentId];
      if (parent) {
        state.ids.push(subtask.id);
        state.entities[subtask.id] = subtask;
        if (!parent.sub_tasks) {
          parent.sub_tasks = [];
        }
        parent.sub_tasks.push(subtask);
        parent.sub_tasks_count = (parent.sub_tasks_count || 0) + 1;
      }
    },
    createSubtask: (
      state,
      action: PayloadAction<{
        parentTaskId: string;
        name: string;
        projectId: string;
        reporterName?: string; // Add optional reporter name for optimistic update
      }>
    ) => {
      const { parentTaskId, name, projectId, reporterName } = action.payload;
      const decodedName = decodeHtmlEntities(name);
      const parent = state.entities[parentTaskId];
      if (parent) {
        // Create a temporary subtask - the real one will come from the socket
        const tempId = `temp-${Date.now()}`;
        const tempSubtask: Task = {
          id: tempId,
          task_key: '',
          title: decodedName,
          name: decodedName,
          description: '',
          status: 'todo',
          priority: 'low',
          phase: 'Development',
          progress: 0,
          assignees: [],
          assignee_names: [],
          labels: [],
          dueDate: undefined,
          due_date: undefined,
          startDate: undefined,
          timeTracking: {
            estimated: 0,
            logged: 0,
          },
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          order: 0,
          parent_task_id: parentTaskId,
          is_sub_task: true,
          sub_tasks_count: 0,
          show_sub_tasks: false,
          isTemporary: true, // Mark as temporary
          reporter: reporterName || '', // Include reporter for optimistic update
        };

        // Add temporary subtask for immediate UI feedback
        if (!parent.sub_tasks) {
          parent.sub_tasks = [];
        }
        parent.sub_tasks.push(tempSubtask);
        parent.sub_tasks_count = (parent.sub_tasks_count || 0) + 1;
        state.entities[tempId] = tempSubtask;
        state.ids.push(tempId);
      }
    },
    removeTemporarySubtask: (
      state,
      action: PayloadAction<{ parentTaskId: string; tempId: string }>
    ) => {
      const { parentTaskId, tempId } = action.payload;
      const parent = state.entities[parentTaskId];
      if (parent && parent.sub_tasks) {
        parent.sub_tasks = parent.sub_tasks.filter(subtask => subtask.id !== tempId);
        parent.sub_tasks_count = Math.max((parent.sub_tasks_count || 0) - 1, 0);
        delete state.entities[tempId];
        state.ids = state.ids.filter(id => id !== tempId);
      }
    },
    /**
     * Reorder subtasks within a parent task.
     * Receives the parent task ID and the new ordered array of subtask objects.
     * Updates both the parent entity's sub_tasks array and each subtask entity's order field.
     */
    reorderSubtasks: (
      state,
      action: PayloadAction<{ parentTaskId: string; orderedSubtasks: Task[] }>
    ) => {
      const { parentTaskId, orderedSubtasks } = action.payload;
      const parent = state.entities[parentTaskId];
      if (!parent) return;
      // Replace the sub_tasks array with the reordered version
      parent.sub_tasks = orderedSubtasks;
      // Update each entity's order field to match the new position
      orderedSubtasks.forEach((subtask, index) => {
        const entity = state.entities[subtask.id];
        if (entity) {
          entity.order = index;
        }
      });
    },
    updateTaskAssignees: (
      state,
      action: PayloadAction<{
        taskId: string;
        assigneeIds: string[];
        assigneeNames: InlineMember[];
      }>
    ) => {
      const { taskId, assigneeIds, assigneeNames } = action.payload;
      const existingTask = state.entities[taskId];

      if (existingTask) {
        state.entities[taskId] = {
          ...existingTask,
          assignees: assigneeIds,
          assignee_names: assigneeNames,
        };
      }
    },
    // Add column-related reducers
    toggleColumnVisibility: (state, action: PayloadAction<string>) => {
      const targetKey = action.payload;

      state.columns.forEach(column => {
        if (column.key === targetKey) {
          column.pinned = !column.pinned;
        }
      });

      state.customColumns.forEach(column => {
        if (column.key === targetKey) {
          column.pinned = !column.pinned;
        }
      });
    },
    addCustomColumn: (state, action: PayloadAction<ITaskListColumn>) => {
      state.customColumns.push(action.payload);
      // Also add to columns array to maintain visibility
      state.columns.push({
        ...action.payload,
        pinned: true, // New columns are visible by default
      });
    },
    updateCustomColumn: (
      state,
      action: PayloadAction<{ key: string; column: ITaskListColumn }>
    ) => {
      const { key, column } = action.payload;
      const index = state.customColumns.findIndex(col => col.key === key);
      if (index !== -1) {
        state.customColumns[index] = column;
        // Update in columns array as well
        const colIndex = state.columns.findIndex(col => col.key === key);
        if (colIndex !== -1) {
          state.columns[colIndex] = { ...column, pinned: state.columns[colIndex].pinned };
        }
      }
    },
    deleteCustomColumn: (state, action: PayloadAction<string>) => {
      const key = action.payload;
      state.customColumns = state.customColumns.filter(col => col.key !== key);
      // Remove from columns array as well
      state.columns = state.columns.filter(col => col.key !== key);
    },
    // Add action to sync backend columns with local fields
    syncColumnsWithFields: (state, action: PayloadAction<{ projectId: string; fields: any[] }>) => {
      const { fields } = action.payload;
      // Update columns based on local fields
      state.columns = state.columns.map(column => {
        const field = fields.find(f => f.key === column.key);
        if (field) {
          return {
            ...column,
            pinned: field.visible,
          };
        }
        return column;
      });
    },
    // Add action to update task counts (comments, attachments, etc.)
    updateTaskCounts: (
      state,
      action: PayloadAction<{
        taskId: string;
        counts: {
          comments_count?: number;
          attachments_count?: number;
          has_subscribers?: boolean;
          has_dependencies?: boolean;
          schedule_id?: string | null; // Add schedule_id for recurring tasks
        };
      }>
    ) => {
      const { taskId, counts } = action.payload;
      const task = state.entities[taskId];
      if (task) {
        // Update only the provided count fields
        if (counts.comments_count !== undefined) {
          task.comments_count = counts.comments_count;
        }
        if (counts.attachments_count !== undefined) {
          task.attachments_count = counts.attachments_count;
        }
        if (counts.has_subscribers !== undefined) {
          task.has_subscribers = counts.has_subscribers;
        }
        if (counts.has_dependencies !== undefined) {
          task.has_dependencies = counts.has_dependencies;
        }
        if (counts.schedule_id !== undefined) {
          task.schedule_id = counts.schedule_id;
        }
      }
    },
    // Replace the "latest comment" fields for a task when comments change so
    // the Latest Comment column in the task list updates without a refresh.
    setTaskLatestComment: (
      state,
      action: PayloadAction<{
        taskId: string;
        comment: { id?: string | null; text: string; at?: string | null; author?: string | null } | null;
      }>
    ) => {
      const { taskId, comment } = action.payload;
      const task = state.entities[taskId];
      if (!task) return;
      task.latest_comment_id = comment?.id ?? null;
      task.latest_comment = comment?.text ?? null;
      task.latest_comment_at = comment?.at ?? null;
      task.latest_comment_author = comment?.author ?? null;
    },
    // Replace the attachments array for a task when a socket event tells us
    // attachments were created/deleted on another client. The handler fetches
    // the fresh list and dispatches it here so the task-list column re-renders.
    setTaskAttachments: (
      state,
      action: PayloadAction<{ taskId: string; attachments: ITaskAttachmentViewModel[] }>
    ) => {
      const { taskId, attachments } = action.payload;
      const task = state.entities[taskId];
      if (!task) return;
      task.attachments = attachments;
      task.attachments_count = attachments.length;
    },
  },
  extraReducers: builder => {
    builder
      .addCase(fetchTasksV3.pending, (state, action) => {
        const isSilent = typeof action.meta.arg === 'object' && (action.meta.arg as any).silent === true;
        if (!isSilent) {
          state.loading = true;
        }
        state.error = null;
        state.latestTasksRequestId = action.meta.requestId;
      })

      .addCase(fetchTasksV3.fulfilled, (state, action) => {
        // A newer fetch (e.g. after a grouping or filter change) supersedes this response.
        if (state.latestTasksRequestId && action.meta.requestId !== state.latestTasksRequestId) return;
        state.loading = false;
        state.loadedProjectId = typeof action.meta.arg === 'string' ? action.meta.arg : action.meta.arg.projectId;
        const { allTasks, groups, grouping } = action.payload;

        // Preserve existing timer state from old tasks before replacing
        const oldTasks = state.entities;
        const tasksWithTimers = (allTasks || []).map(task => {
          const oldTask = oldTasks[task.id];
          
          let fixedTask = task;
          
          // When grouped by phase, populate phase from group membership
          if ((!fixedTask.phase || fixedTask.phase.trim() === '') && grouping === 'phase' && groups && groups.length > 0) {
            // Find which group this task belongs to
            const taskGroup = groups.find(g => g.taskIds && g.taskIds.includes(task.id));
            if (taskGroup && taskGroup.id) {
              // Set the phase to the group ID
              fixedTask = { ...fixedTask, phase: taskGroup.id };
            }
          }
          
          if (fixedTask.timeTracking?.activeTimer || oldTask?.timeTracking?.activeTimer) {
            // Preserve the timer state from the old task
            return {
              ...fixedTask,
              timeTracking: {
                ...fixedTask.timeTracking,
                activeTimer: oldTask?.timeTracking?.activeTimer || fixedTask.timeTracking?.activeTimer,
              },
            };
          }
          return fixedTask;
        });

        tasksAdapter.setAll(state as EntityState<Task, string>, tasksWithTimers); // Ensure allTasks is an array
        state.ids = tasksWithTimers.map(task => task.id); // Also update ids
        state.groups = groups;
        state.grouping = grouping;
      })
      .addCase(fetchTasksV3.rejected, (state, action) => {
        if (state.latestTasksRequestId && action.meta.requestId !== state.latestTasksRequestId) return;
        state.loading = false;
        state.error =
          action.error?.message || (action.payload as string) || 'Failed to load tasks (V3)';
        const isSilent =
          typeof action.meta.arg === 'object' && (action.meta.arg as any).silent === true;
        if (!isSilent) {
          state.ids = [];
          state.entities = {};
          state.groups = [];
        }
      })
      .addCase(fetchSubTasks.pending, (state, action) => {
        // Set loading state for specific task
        const { taskId } = action.meta.arg;
        state.loadingSubtasks[taskId] = true;
        state.error = null;
      })
      .addCase(fetchSubTasks.fulfilled, (state, action) => {
        const { parentTaskId, subtasks } = action.payload;
        const parentTask = state.entities[parentTaskId];
        // Clear loading state
        state.loadingSubtasks[parentTaskId] = false;
        if (parentTask && subtasks) {
          // Convert subtasks to the proper format
          const convertedSubtasks = subtasks.map(subtask => {
            const subtaskTitle = decodeHtmlEntities(subtask.name || subtask.title).trim();
            const progress = resolveTaskProgress(subtask);

            return {
              id: subtask.id || '',
              task_key: subtask.task_key || '',
              title: subtaskTitle,
              name: subtaskTitle,
              description: subtask.description || '',
              status: subtask.status || 'todo',
              priority: subtask.priority || 'low',
              phase: subtask.phase_name || subtask.phase || 'Development',
              progress,
              complete_ratio: progress,
              progress_value: progress,
              assignees: subtask.assignees || [],
              assignee_names: subtask.assignee_names || subtask.names || [],
              labels: subtask.labels || [],
              dueDate: subtask.end_date || subtask.dueDate,
              due_date: subtask.end_date || subtask.due_date,
              startDate: subtask.start_date || subtask.startDate,
              timeTracking: subtask.timeTracking || {
                estimated: 0,
                logged: 0,
              },
              createdAt: subtask.created_at || subtask.createdAt || new Date().toISOString(),
              created_at: subtask.created_at || subtask.createdAt || new Date().toISOString(),
              updatedAt: subtask.updated_at || subtask.updatedAt || new Date().toISOString(),
              updated_at: subtask.updated_at || subtask.updatedAt || new Date().toISOString(),
              order: subtask.sort_order || subtask.order || 0,
              parent_task_id: parentTaskId,
              is_sub_task: true,
              sub_tasks_count: subtask.sub_tasks_count || 0, // Use actual count from backend
              // Auto-expand subtasks that have filtered children
              show_sub_tasks: subtask.has_filtered_children || false,
              has_filtered_children: subtask.has_filtered_children || false,
              // Add indicator fields for icons
              comments_count: subtask.comments_count || 0,
              has_subscribers: subtask.has_subscribers || false,
              attachments_count: subtask.attachments_count || 0,
              attachments: subtask.attachments || [],
              latest_comment_id: subtask.latest_comment_id || null,
              latest_comment: subtask.latest_comment || null,
              latest_comment_at: subtask.latest_comment_at || null,
              latest_comment_author: subtask.latest_comment_author || null,
              has_dependencies: subtask.has_dependencies || false,
              schedule_id: subtask.schedule_id || null,
              reporter: subtask.reporter || undefined, // Add reporter field mapping
            };
          });

          // Update parent task with subtasks
          parentTask.sub_tasks = convertedSubtasks;
          parentTask.sub_tasks_count = convertedSubtasks.length;

          // Add subtasks to entities so they can be accessed by ID
          convertedSubtasks.forEach(subtask => {
            state.entities[subtask.id] = subtask;
            if (!state.ids.includes(subtask.id)) {
              state.ids.push(subtask.id);
            }
          });
        }
      })
      .addCase(fetchSubTasks.rejected, (state, action) => {
        // Clear loading state and set error
        const { taskId } = action.meta.arg;
        state.loadingSubtasks[taskId] = false;
        state.error =
          action.error.message ||
          (action.payload as string) ||
          'Failed to fetch subtasks. Please try again.';
      })
      .addCase(fetchTasks.pending, state => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchTasks.fulfilled, (state, action) => {
        state.loading = false;
        tasksAdapter.setAll(state as EntityState<Task, string>, action.payload || []); // Ensure payload is an array
        state.ids = (action.payload || []).map(task => task.id); // Also update ids
        state.groups = []; // Assuming no groups when using old fetchTasks
        state.grouping = undefined; // Assuming no grouping when using old fetchTasks
      })
      .addCase(fetchTasks.rejected, (state, action) => {
        state.loading = false;
        state.error = action.error?.message || (action.payload as string) || 'Failed to load tasks';
        state.ids = [];
        state.entities = {};
        state.groups = [];
      })
      // Add column-related extraReducers
      .addCase(fetchTaskListColumns.pending, state => {
        state.loadingColumns = true;
        state.error = null;
      })
      .addCase(fetchTaskListColumns.fulfilled, (state, action) => {
        state.loadingColumns = false;

        // Process standard columns
        const standardColumns = action.payload.standard;
        standardColumns.splice(1, 0, {
          key: 'TASK',
          name: 'Task',
          index: 1,
          pinned: true,
        });
        // Process custom columns with safety check
        const customPayload = action.payload.custom;
        const customColumns = Array.isArray(customPayload)
          ? customPayload.map((col: any) => ({
            ...col,
            isCustom: true,
          }))
          : [];

        // Merge columns
        state.columns = [...standardColumns, ...customColumns];
        state.customColumns = customColumns;
      })
      .addCase(fetchTaskListColumns.rejected, (state, action) => {
        state.loadingColumns = false;
        state.error = action.error.message || 'Failed to fetch task list columns';
      })
      .addCase(fetchCustomColumns.pending, state => {
        state.loadingColumns = true;
        state.error = null;
      })
      .addCase(fetchCustomColumns.fulfilled, (state, action) => {
        state.loadingColumns = false;
        const incomingCustomColumns = Array.isArray(action.payload) ? action.payload : [];
        state.customColumns = incomingCustomColumns;

        // Replace custom part in state.columns to avoid duplicate merges.
        const standardColumns = state.columns.filter(col => !col.custom_column);
        state.columns = [...standardColumns, ...incomingCustomColumns];
      })
      .addCase(fetchCustomColumns.rejected, (state, action) => {
        state.loadingColumns = false;
        state.error = action.error.message || 'Failed to fetch custom columns';
      })
      .addCase(updateColumnVisibility.fulfilled, (state, action) => {
        state.columns.forEach(column => {
          if (column.key === action.payload.key) {
            column.pinned = action.payload.pinned;
          }
        });

        state.customColumns.forEach(column => {
          if (column.key === action.payload.key) {
            column.pinned = action.payload.pinned;
          }
        });
      })
      .addCase(updateColumnVisibility.rejected, (state, action) => {
        state.error = action.payload as string;
      });
  },
});

// Export the slice reducer and actions
export const {
  setTasks,
  addTask,
  addTaskToGroup,
  updateTask,
  deleteTask,
  bulkUpdateTasks,
  bulkUpdateTaskStatuses,
  bulkDeleteTasks,
  reorderTasks,
  moveTaskToGroup,
  moveTaskBetweenGroups,
  optimisticTaskMove,
  reorderTasksInGroup,
  convertTaskToSubtask,
  setLoading,
  setError,
  setSelectedPriorities,
  setSearch,
  setArchived,
  setIncludeArchived,
  setDuplicateTaskModalStatus,
  setDuplicateTask,
  toggleArchived,
  setSortField,
  setSortOrder,
  setSort,
  resetTaskManagement,
  toggleTaskExpansion,
  addSubtaskToParent,
  updateTaskAssignees,
  createSubtask,
  removeTemporarySubtask,
  reorderSubtasks,
  // Add column-related actions
  toggleColumnVisibility,
  addCustomColumn,
  updateCustomColumn,
  deleteCustomColumn,
  syncColumnsWithFields,
  updateTaskCounts,
  setTaskLatestComment,
  setTaskAttachments,
} = taskManagementSlice.actions;

// Export the selectors
// Export the selectors from the new file to avoid circular dependencies
export * from './task-management.selectors';

// Export the reducer as default
export default taskManagementSlice.reducer;
