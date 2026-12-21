import {
  ITaskListColumn,
  ITaskListGroup,
  ITaskListMemberFilter,
} from '@/types/tasks/taskList.types';
import apiClient from '@api/api-client';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import { toQueryString } from '@/utils/toQueryString';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { ITaskFormViewModel, ITaskViewModel } from '@/types/tasks/task.types';
import { InlineMember } from '@/types/teamMembers/inlineMember.types';

const rootUrl = `${API_BASE_URL}/tasks`;

export interface ITaskListConfigV2 {
  id: string;
  field: string | null;
  order: string | null;
  search: string | null;
  statuses: string | null;
  members: string | null;
  projects: string | null;
  labels?: string | null;
  priorities?: string | null;
  phases?: string | null;
  epics?: string | null;
  /** Software-project quick filters, space separated: `mine bugs blocked`. */
  quick_filters?: string | null;
  archived?: boolean;
  /** When true, list returns both archived and non-archived tasks (Sprints history). */
  include_archived?: boolean;
  count?: boolean;
  parent_task?: string;
  group?: string;
  /** Apply the project status-category order to task-list status groups. */
  category_order?: boolean;
  isSubtasksInclude: boolean;
  include_empty?: string; // Include empty groups in response
  customColumns?: boolean; // Include custom column values in response
  custom_column_ids?: string;
  include_attachments?: boolean;
  include_latest_comment?: boolean;
  group_tasks?: boolean;
}

export interface ITaskListV3Response {
  groups: Array<{
    id: string;
    title: string;
    groupType: 'status' | 'priority' | 'phase' | 'assignee';
    groupValue: string;
    collapsed: boolean;
    tasks?: any[];
    taskIds: string[];
    color: string;
  }>;
  allTasks: any[];
  grouping: string;
  totalTasks: number;
  /** TVR-15/16: true when the response is filtered to the requester's assigned tasks */
  assignee_scope_active?: boolean;
}

export interface IQuickTaskSearchResult {
  id: string;
  name: string;
  task_no: number;
  project_id: string;
  project_name: string;
  project_key: string;
}

export interface IMoveTasksToProjectPayload {
  task_ids: string[];
  source_project_id: string;
  destination_project_id: string;
  mapping: {
    status: Record<string, string>;
    phase?: Record<string, string>;
    custom_fields?: Record<string, string>;
  };
  options: {
    move_subtasks: boolean;
    keep_assignees_if_member_exists: boolean;
    keep_labels_by_name: boolean;
  };
}

export interface IMoveTasksToProjectResponse {
  moved_task_ids: string[];
  unmoved_task_ids: string[];
  warnings: Array<{ task_id: string; code: string; message: string }>;
  destination_refresh_hint: { project_id: string };
}


export const tasksApiService = {
  getTaskList: async (config: ITaskListConfigV2): Promise<IServerResponse<ITaskListGroup[]>> => {
    const q = toQueryString(config);
    const response = await apiClient.get(`${rootUrl}/list/v2/${config.id}${q}`);
    return response.data;
  },

  searchTasks: async (
    index: number,
    size: number,
    search: string | null
  ): Promise<IServerResponse<{ total: number; data: IQuickTaskSearchResult[] }>> => {
    const q = toQueryString({ index, size, search: search || '' });
    const response = await apiClient.get(`${rootUrl}/quick-search${q}`);
    return response.data;
  },

  fetchTaskAssignees: async (
    projectId: string
  ): Promise<IServerResponse<ITeamMemberViewModel[]>> => {
    const response = await apiClient.get(`${rootUrl}/assignees/${projectId}`);
    return response.data;
  },

  fetchTaskListColumns: async (projectId: string): Promise<IServerResponse<ITaskListColumn[]>> => {
    const response = await apiClient.get(`${rootUrl}/list/columns/${projectId}`);
    return response.data;
  },

  getFormViewModel: async (
    taskId: string | null,
    projectId: string | null,
    accessContext?: { from?: string | null }
  ): Promise<IServerResponse<ITaskFormViewModel>> => {
    const params: string[] = [];
    if (taskId) params.push(`task_id=${taskId}`);
    if (projectId) params.push(`project_id=${projectId}`);
    if (accessContext?.from) params.push(`from=${encodeURIComponent(accessContext.from)}`);
    const q = params.length ? `?${params.join('&')}` : '';
    const response = await apiClient.get(`${rootUrl}/info${q}`);
    return response.data;
  },

  deleteTask: async (taskId: string): Promise<IServerResponse<void>> => {
    const response = await apiClient.delete(`${rootUrl}/${taskId}`);
    return response.data;
  },

  toggleColumnVisibility: async (
    projectId: string,
    item: ITaskListColumn
  ): Promise<IServerResponse<ITaskListColumn>> => {
    const response = await apiClient.put(`${rootUrl}/list/columns/${projectId}`, item);
    return response.data;
  },

  getSubscribers: async (taskId: string): Promise<IServerResponse<InlineMember[]>> => {
    const response = await apiClient.get(`${rootUrl}/subscribers/${taskId}`);
    return response.data;
  },

  convertToSubtask: async (
    taskId: string,
    projectId: string,
    parentTaskId: string,
    groupBy: string,
    toGroupId: string
  ): Promise<IServerResponse<void>> => {
    const response = await apiClient.post(`${rootUrl}/convert-to-subtask`, {
      id: taskId,
      project_id: projectId,
      parent_task_id: parentTaskId,
      group_by: groupBy,
      to_group_id: toGroupId,
    });
    return response.data;
  },

  moveSubtask: async (
    taskId: string,
    projectId: string,
    parentTaskId: string
  ): Promise<IServerResponse<void>> => {
    const response = await apiClient.post(`${rootUrl}/move-subtask`, {
      id: taskId,
      project_id: projectId,
      parent_task_id: parentTaskId,
    });
    return response.data;
  },

  convertToTask: async (taskId: string, projectId: string): Promise<IServerResponse<void>> => {
    const response = await apiClient.post(`${rootUrl}/convert`, {
      id: taskId,
      project_id: projectId,
    });
    return response.data;
  },

  searchTask: async (
    taskId: string | undefined,
    projectId: string,
    searchQuery: string
  ): Promise<IServerResponse<{ label: string; value: string; task_key?: string }[]>> => {
    const q = toQueryString({ taskId, projectId, searchQuery });
    const response = await apiClient.get(`${rootUrl}/search${q}`);
    return response.data;
  },

  getTaskDependencyStatus: async (
    taskId: string,
    statusId: string
  ): Promise<IServerResponse<{ can_continue: boolean }>> => {
    const q = toQueryString({ taskId, statusId });
    const response = await apiClient.get(`${rootUrl}/dependency-status${q}`);
    return response.data;
  },

  getTaskListV3: async (
    config: ITaskListConfigV2
  ): Promise<IServerResponse<ITaskListV3Response>> => {
    const q = toQueryString({ ...config, include_empty: 'true' });
    const response = await apiClient.get(`${rootUrl}/list/v3/${config.id}${q}`);
    return response.data;
  },

  refreshTaskProgress: async (projectId: string): Promise<IServerResponse<{ message: string }>> => {
    const response = await apiClient.post(`${rootUrl}/refresh-progress/${projectId}`);
    return response.data;
  },

  getTaskProgressStatus: async (
    projectId: string
  ): Promise<
    IServerResponse<{
      projectId: string;
      totalTasks: number;
      completedTasks: number;
      avgProgress: number;
      lastUpdated: string;
      completionPercentage: number;
    }>
  > => {
    const response = await apiClient.get(`${rootUrl}/progress-status/${projectId}`);
    return response.data;
  },

  // API method to reorder tasks
  reorderTasks: async (params: {
    taskIds: string[];
    newOrder: number[];
    projectId: string;
  }): Promise<IServerResponse<{ done: boolean }>> => {
    const response = await apiClient.post(`${rootUrl}/reorder`, {
      task_ids: params.taskIds,
      new_order: params.newOrder,
      project_id: params.projectId,
    });
    return response.data;
  },

  // API method to update task group (status, priority, phase)
  updateTaskGroup: async (params: {
    taskId: string;
    groupType: 'status' | 'priority' | 'phase';
    groupValue: string;
    projectId: string;
  }): Promise<IServerResponse<{ done: boolean }>> => {
    const response = await apiClient.put(`${rootUrl}/${params.taskId}/group`, {
      group_type: params.groupType,
      group_value: params.groupValue,
      project_id: params.projectId,
    });
    return response.data;
  },

  /** Submit task IDs, destination mappings, and move options to the server. */
  moveTasksToProject: async (
    payload: IMoveTasksToProjectPayload
  ): Promise<IServerResponse<IMoveTasksToProjectResponse>> => {
    const response = await apiClient.post(`${rootUrl}/move-project`, payload);
    return response.data;
  },
};
