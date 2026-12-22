import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import { API_BASE_URL } from '@/shared/constants';
import { getCsrfToken, ensureCsrfToken } from '../api-client';
import config from '@/config/env';
import {
  PickerType,
  ScheduleData,
  DateList,
  Member,
  Project,
  Settings,
  ProjectTimelineItem,
} from '@/types/schedule/schedule-v2.types';
import { IServerResponse } from '@/types/common.types';

const rootUrl = `${config.apiUrl}${API_BASE_URL}/schedule-gannt-v2`;

// Define types for RTK Query
interface WorkloadData {
  id: string;
  name: string;
  totalHours: number;
  allocatedHours: number;
  availableHours: number;
  utilizationPercent: number;
  projectCount: number;
  status: 'available' | 'normal' | 'fully-allocated' | 'overallocated';
  conflicts?: Array<{
    type: 'overallocation' | 'schedule-conflict';
    message: string;
    severity: 'low' | 'medium' | 'high';
  }>;
}

interface ResourceAllocation {
  memberId: string;
  projectId: string;
  allocatedHours: number;
  startDate?: string;
  endDate?: string;
}

interface RebalanceRequest {
  memberIds?: string[];
  strategy?: 'even' | 'skills' | 'priority';
  maxUtilization?: number;
}

interface CapacityReportRequest {
  startDate: string;
  endDate: string;
  teamId?: string;
}

interface WorkloadRequest {
  memberId?: string;
  startDate?: string;
  endDate?: string;
}

interface DateRequest {
  type: string;
  date: string;
}

interface MemberProjectsRequest {
  id: string;
  chartStart?: string;
  chartEnd?: string;
}

interface ScheduleSubmitRequest {
  schedule: ScheduleData;
}

interface SettingsUpdateRequest {
  workingDays: string[];
  workingHours: number;
}

// Task Timeline Types
interface TaskTimelineFilters {
  startDate?: string;
  endDate?: string;
  memberId?: string;
  projectId?: string;
  statusId?: string;
  priorityId?: string;
  clientName?: string;
}

export interface TaskTimelineItem {
  id: string;
  name: string;
  start_date: string | null;
  end_date: string | null;
  parent_task_id: string | null;
  parent_task_name: string | null;
  project_id: string;
  project_name: string;
  project_color: string;
  status_id: string;
  status_name: string;
  status_color: string;
  is_done_status: boolean;
  priority_id: string;
  priority_name: string;
  priority_color: string;
  phase_name: string | null;
  phase_color: string | null;
  done: boolean;
  total_minutes: number;
  assignees: Array<{
    id: string;
    user_id: string;
    name: string;
    email: string;
    avatar_url: string | null;
  }>;
  subtask_count: number;
  completed_subtask_count: number;
}

interface UpdateTaskDatesRequest {
  taskId: string;
  start_date: string | null;
  end_date: string | null;
}

interface TaskConflict {
  type: 'time-off' | 'overallocation';
  severity: 'low' | 'medium' | 'high';
  message: string;
  details: any;
}

export interface WorkingCalendarResponse {
  /** Lower-case weekday names, e.g. ['monday', 'tuesday'] */
  working_days: string[];
  /** YYYY-MM-DD, recurring holidays already expanded for the range */
  holidays: string[];
}

// Time-Off Types
export type TimeOffStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

export interface TimeOffEntry {
  id: string;
  team_member_id: string;
  start_date: string;
  end_date: string;
  reason: string | null;
  is_full_day: boolean;
  hours_off: number | null;
  timezone: string | null;
  type: 'vacation' | 'sick' | 'personal' | 'other' | null;
  created_at: string;
  member_name: string;
  member_email: string;
  member_avatar: string | null;
  /** Only approved time off reduces capacity. Rows from older servers have none: treat as approved. */
  status?: TimeOffStatus;
  requested_by?: string | null;
  requested_by_name?: string | null;
  decided_by?: string | null;
  decided_by_name?: string | null;
  decided_at?: string | null;
  decision_note?: string | null;
  /** A pending request whose first day has already passed. */
  is_overdue?: boolean;
  /** Present on the response of create / date change: tasks that still need a decision. */
  conflicting_tasks_count?: number | null;
}

export interface TimeOffFilters {
  teamMemberId?: string;
  startDate?: string;
  endDate?: string;
  activeTeamOnly?: boolean;
  /** Comma separated statuses, or "all". The server defaults to approved only. */
  status?: string;
}

export interface TimeOffPendingCount {
  count: number;
  overdue_count: number;
}

export interface TimeOffCancelPreview {
  added_members: Array<{
    task_id: string;
    task_name: string;
    member_id: string;
    member_name: string;
    has_logged_time: boolean;
    remove_by_default: boolean;
  }>;
}

export type ResolutionAction = 'keep' | 'unassign' | 'redistribute' | 'cover_by_coassignee' | 'reassign';

export interface AffectedTaskDay {
  date: string;
  needed_hours: number;
  co_assignees: Array<{ member_id: string; name: string; free_hours: number }>;
  coverable: boolean;
}

export interface AffectedFreeMember {
  member_id: string;
  name: string;
  avatar_url: string | null;
  min_free_hours: number;
  free_by_day: Record<string, number>;
  enough: boolean;
}

export interface AffectedTask {
  task_id: string;
  name: string;
  project_id: string;
  project_name: string | null;
  project_color: string | null;
  parent_task_id: string | null;
  parent_task_name: string | null;
  start_date: string | null;
  end_date: string | null;
  total_minutes: number;
  is_recurring: boolean;
  has_logged_time: boolean;
  assignee_ids: string[];
  days: AffectedTaskDay[];
  total_needed_hours: number;
  redistribute: null | {
    available: boolean;
    fits: boolean;
    per_day: Array<{
      date: string;
      current_hours: number;
      added_hours: number;
      resulting_hours: number;
      capacity: number;
      over: boolean;
    }>;
  };
  free_members: AffectedFreeMember[];
  suggested: { action: ResolutionAction; to_member_id?: string };
  disabled_actions: Array<{ action: ResolutionAction; reason: string }>;
  existing_resolution: { action: ResolutionAction; to_member_id: string | null } | null;
  /** Already reassigned or unassigned for this leave: it cannot be changed again. */
  locked: boolean;
}

export interface TimeOffAffectedResponse {
  leave: {
    id: string;
    member: { id: string; name: string; avatar: string | null };
    start_date: string;
    end_date: string;
    is_full_day: boolean;
    hours_off: number | null;
    type: TimeOffEntry['type'];
    reason: string | null;
    status: TimeOffStatus;
    /** Version of the request the approver is looking at; sent back so approval binds to it. */
    revision: string;
  };
  today: string;
  leave_days: string[];
  tasks: AffectedTask[];
  summary: { tasks_count: number; total_needed_hours: number };
}

export interface TimeOffResolution {
  task_id: string;
  action: ResolutionAction;
  to_member_id?: string;
}

export interface TimeOffConflict {
  id: string;
  team_member_id: string;
  start_date: string;
  end_date: string;
  conflicting_tasks_count: number;
}

export interface CreateTimeOffRequest {
  team_member_id: string;
  start_date: string;
  end_date: string;
  reason?: string;
  is_full_day?: boolean;
  hours_off?: number | null;
  timezone?: string | null;
  type?: 'vacation' | 'sick' | 'personal' | 'other' | null;
}

export interface UpdateTimeOffRequest {
  id: string;
  start_date?: string;
  end_date?: string;
  reason?: string;
  is_full_day?: boolean;
  hours_off?: number | null;
  timezone?: string | null;
  type?: 'vacation' | 'sick' | 'personal' | 'other' | null;
}

export interface TimeOffSummary {
  team_member_id: string;
  member_name: string;
  member_email: string;
  time_off_periods: Array<{
    id: string;
    start_date: string;
    end_date: string;
    reason: string | null;
    is_full_day: boolean;
    hours_off: number | null;
    timezone: string | null;
    type: 'vacation' | 'sick' | 'personal' | 'other' | null;
  }>;
  total_days_off: number;
}

export const scheduleApi = createApi({
  reducerPath: 'scheduleApi',
  baseQuery: fetchBaseQuery({
    baseUrl: rootUrl,
    credentials: 'include',
    prepareHeaders: async (headers, { endpoint, type }) => {
      // Add authentication headers
      headers.set('Content-Type', 'application/json');
      headers.set('Accept', 'application/json');

      // Add CSRF token for state-changing requests. `type` here is RTK Query's own
      // 'query' | 'mutation' discriminator, not the HTTP verb — comparing it against
      // HTTP method strings was always false, so the CSRF header was never attached
      // and every mutation in this API slice was silently rejected (403) by the
      // backend's global CSRF check.
      const isStateChanging = type === 'mutation';
      if (isStateChanging) {
        // Ensure CSRF token is available
        await ensureCsrfToken();
        const csrfToken = getCsrfToken();
        if (csrfToken) {
          headers.set('X-CSRF-Token', csrfToken);
        }
      }

      return headers;
    },
  }),
  tagTypes: [
    'Settings',
    'DateList',
    'Members',
    'MemberProjects',
    'Workload',
    'Allocation',
    'CapacityReport',
    'Conflicts',
    'TaskTimeline',
    'TimeOff',
    'TimeOffPending',
    'Capacity',
    'ProjectsTimeline',
  ],
  endpoints: builder => ({
    // Settings endpoints
    fetchScheduleSettings: builder.query<IServerResponse<Settings>, void>({
      query: () => '/settings',
      providesTags: ['Settings'],
    }),

    // Working weekdays + holiday dates of a range, for splitting task hours over working days.
    fetchWorkingCalendar: builder.query<
      IServerResponse<WorkingCalendarResponse>,
      { startDate: string; endDate: string }
    >({
      query: ({ startDate, endDate }) => `/calendar?startDate=${startDate}&endDate=${endDate}`,
      providesTags: ['Settings'],
    }),

    updateScheduleSettings: builder.mutation<IServerResponse<any>, SettingsUpdateRequest>({
      query: ({ workingDays, workingHours }) => ({
        url: '/settings',
        method: 'PUT',
        body: { workingDays, workingHours },
      }),
      invalidatesTags: ['Settings'],
    }),

    // Date and timeline endpoints
    fetchScheduleDates: builder.query<IServerResponse<DateList>, DateRequest>({
      query: ({ type, date }) => `/dates/${date}/${type}`,
      providesTags: ['DateList'],
    }),

    // Members and projects endpoints
    fetchScheduleMembers: builder.query<IServerResponse<Member[]>, void>({
      query: () => '/members',
      providesTags: ['Members'],
    }),

    fetchMemberProjects: builder.query<IServerResponse<Project>, MemberProjectsRequest>({
      query: ({ id, chartStart, chartEnd }) => {
        const params = new URLSearchParams();
        if (chartStart) params.append('chartStart', chartStart);
        if (chartEnd) params.append('chartEnd', chartEnd);
        return `/members/projects/${id}${params.toString() ? `?${params.toString()}` : ''}`;
      },
      providesTags: (result, error, { id, chartStart }) => [
        { type: 'MemberProjects' as const, id },
        { type: 'MemberProjects' as const, id: `${id}-${chartStart}` },
        // Add more granular tags for better cache management
        { type: 'TaskTimeline' as const, id: `member-${id}` },
        'Workload', // General workload tag for broader invalidation
      ],
      // Keep data fresh for real-time updates but allow some caching
      keepUnusedDataFor: 10, // Reduced from 30 to 10 seconds for more responsive updates
    }),

    // Schedule submission
    submitScheduleData: builder.mutation<IServerResponse<any>, ScheduleSubmitRequest>({
      query: ({ schedule }) => ({
        url: '/schedule',
        method: 'POST',
        body: schedule,
      }),
      invalidatesTags: ['Members', 'Workload'],
    }),

    // ============================================
    // Task Timeline Endpoints (NEW)
    // ============================================
    fetchTaskTimeline: builder.query<IServerResponse<TaskTimelineItem[]>, TaskTimelineFilters>({
      query: filters => {
        const params = new URLSearchParams();
        if (filters.startDate) params.append('startDate', filters.startDate);
        if (filters.endDate) params.append('endDate', filters.endDate);
        if (filters.memberId) params.append('memberId', filters.memberId);
        if (filters.projectId) params.append('projectId', filters.projectId);
        if (filters.statusId) params.append('statusId', filters.statusId);
        if (filters.priorityId) params.append('priorityId', filters.priorityId);
        if (filters.clientName) params.append('clientName', filters.clientName);
        return `/tasks?${params.toString()}`;
      },
      providesTags: ['TaskTimeline'],
    }),

    // ============================================
    // Project Timeline Endpoints (Portfolio View, NEW)
    // ============================================
    fetchProjectsTimeline: builder.query<IServerResponse<ProjectTimelineItem[]>, void>({
      query: () => '/timeline/projects',
      providesTags: ['ProjectsTimeline'],
    }),

    updateProjectTimelineDates: builder.mutation<
      IServerResponse<any>,
      { projectId: string; start_date: string; end_date: string }
    >({
      query: ({ projectId, start_date, end_date }) => ({
        url: `/timeline/projects/${projectId}/dates`,
        method: 'PUT',
        body: { start_date, end_date },
      }),
      invalidatesTags: ['ProjectsTimeline'],
    }),

    updateTaskDates: builder.mutation<IServerResponse<any>, UpdateTaskDatesRequest>({
      query: ({ taskId, start_date, end_date }) => ({
        url: `/tasks/${taskId}/dates`,
        method: 'PUT',
        body: { start_date, end_date },
      }),
      invalidatesTags: ['TaskTimeline', 'Workload'],
      // Optimistic update
      async onQueryStarted({ taskId, start_date, end_date }, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
        } catch (error) {
          console.error('Failed to update task dates:', error);
        }
      },
    }),

    fetchTaskConflicts: builder.query<IServerResponse<{ conflicts: TaskConflict[] }>, string>({
      query: taskId => `/tasks/${taskId}/conflicts`,
      providesTags: ['Conflicts'],
    }),

    // ============================================
    // Time-Off Endpoints (NEW)
    // ============================================
    fetchTimeOff: builder.query<IServerResponse<TimeOffEntry[]>, TimeOffFilters>({
      query: filters => {
        const params = new URLSearchParams();
        if (filters.teamMemberId) params.append('teamMemberId', filters.teamMemberId);
        if (filters.startDate) params.append('startDate', filters.startDate);
        if (filters.endDate) params.append('endDate', filters.endDate);
        if (filters.activeTeamOnly) params.append('activeTeamOnly', 'true');
        if (filters.status) params.append('status', filters.status);
        return `/time-off?${params.toString()}`;
      },
      providesTags: ['TimeOff'],
    }),

    // Owner/Admin only: how many requests wait for a decision.
    fetchTimeOffPendingCount: builder.query<IServerResponse<TimeOffPendingCount>, void>({
      query: () => '/time-off/pending-count',
      providesTags: ['TimeOffPending'],
    }),

    fetchTimeOffCancelPreview: builder.query<IServerResponse<TimeOffCancelPreview>, string>({
      query: id => `/time-off/${id}/cancel-preview`,
      // Always read fresh: it depends on who has logged time right now.
      keepUnusedDataFor: 0,
    }),

    fetchTimeOffAffectedTasks: builder.query<IServerResponse<TimeOffAffectedResponse>, string>({
      query: id => `/time-off/${id}/affected-tasks`,
      keepUnusedDataFor: 0,
    }),

    // Owner/Admin: approved leave that still has tasks needing a decision.
    fetchTimeOffConflicts: builder.query<IServerResponse<TimeOffConflict[]>, { startDate?: string; endDate?: string } | void>({
      query: range => {
        const params = new URLSearchParams();
        if (range?.startDate) params.append('startDate', range.startDate);
        if (range?.endDate) params.append('endDate', range.endDate);
        const qs = params.toString();
        return `/time-off/conflicts${qs ? `?${qs}` : ''}`;
      },
      providesTags: ['TimeOffPending'],
    }),

    fetchTimeOffSummary: builder.query<
      IServerResponse<TimeOffSummary[]>,
      { startDate: string; endDate: string }
    >({
      query: ({ startDate, endDate }) =>
        `/time-off/summary?startDate=${startDate}&endDate=${endDate}`,
      providesTags: ['TimeOff'],
    }),

    createTimeOff: builder.mutation<IServerResponse<TimeOffEntry>, CreateTimeOffRequest>({
      query: body => ({
        url: '/time-off',
        method: 'POST',
        body,
      }),
      invalidatesTags: ['TimeOff', 'TimeOffPending', 'TaskTimeline', 'Capacity', 'Workload', 'Members', 'MemberProjects'],
    }),

    updateTimeOff: builder.mutation<IServerResponse<TimeOffEntry>, UpdateTimeOffRequest>({
      query: ({ id, ...body }) => ({
        url: `/time-off/${id}`,
        method: 'PUT',
        body,
      }),
      invalidatesTags: ['TimeOff', 'TimeOffPending', 'TaskTimeline', 'Capacity', 'Workload', 'Members', 'MemberProjects'],
    }),

    cancelTimeOff: builder.mutation<
      IServerResponse<TimeOffEntry & { removed_task_ids?: string[]; kept_members?: unknown[] }>,
      { id: string; note?: string; remove_added_member_task_ids?: string[] }
    >({
      query: ({ id, ...body }) => ({ url: `/time-off/${id}/cancel`, method: 'POST', body }),
      invalidatesTags: ['TimeOff', 'TimeOffPending', 'TaskTimeline', 'Capacity', 'Workload', 'Members', 'MemberProjects'],
    }),

    // Approve and resolve the member's tasks in one step. No resolutions = leave every task as it is.
    approveTimeOff: builder.mutation<
      IServerResponse<{ time_off: TimeOffEntry; warnings: string[] }>,
      { id: string; revision: string; note?: string; resolutions?: TimeOffResolution[] }
    >({
      query: ({ id, revision, note, resolutions }) => ({
        url: `/time-off/${id}/approve`,
        method: 'POST',
        body: { revision, note, resolutions: resolutions ?? [] },
      }),
      invalidatesTags: ['TimeOff', 'TimeOffPending', 'TaskTimeline', 'Capacity', 'Workload', 'Members', 'MemberProjects'],
    }),

    // Resolve (or re-resolve) the tasks of leave that is already approved.
    resolveTimeOff: builder.mutation<
      IServerResponse<{ resolutions: TimeOffResolution[]; warnings: string[] }>,
      { id: string; revision?: string; resolutions: TimeOffResolution[] }
    >({
      query: ({ id, revision, resolutions }) => ({ url: `/time-off/${id}/resolve`, method: 'POST', body: { revision, resolutions } }),
      invalidatesTags: ['TimeOff', 'TimeOffPending', 'TaskTimeline', 'Capacity', 'Workload', 'Members', 'MemberProjects'],
    }),

    rejectTimeOff: builder.mutation<IServerResponse<TimeOffEntry>, { id: string; note: string }>({
      query: ({ id, note }) => ({ url: `/time-off/${id}/reject`, method: 'POST', body: { note } }),
      invalidatesTags: ['TimeOff', 'TimeOffPending'],
    }),

    deleteTimeOff: builder.mutation<IServerResponse<null>, string>({
      query: id => ({
        url: `/time-off/${id}`,
        method: 'DELETE',
      }),
      invalidatesTags: ['TimeOff', 'TimeOffPending', 'TaskTimeline', 'Capacity', 'Workload', 'Members', 'MemberProjects'],
    }),

    // Resource Management & Workload endpoints
    fetchMemberWorkload: builder.query<IServerResponse<WorkloadData[]>, WorkloadRequest>({
      query: ({ memberId, startDate, endDate }) => {
        const params = new URLSearchParams();
        if (memberId) params.append('memberId', memberId);
        if (startDate) params.append('startDate', startDate);
        if (endDate) params.append('endDate', endDate);

        return `/workload?${params.toString()}`;
      },
      providesTags: ['Workload'],
    }),

    updateResourceAllocation: builder.mutation<IServerResponse<any>, ResourceAllocation>({
      query: ({ memberId, projectId, allocatedHours, startDate, endDate }) => ({
        url: '/allocation',
        method: 'PUT',
        body: {
          memberId,
          projectId,
          allocatedHours,
          startDate,
          endDate,
        },
      }),
      invalidatesTags: ['Workload', 'Members', 'Allocation'],
      // Optimistic update
      async onQueryStarted({ memberId, projectId, allocatedHours }, { dispatch, queryFulfilled }) {
        try {
          await queryFulfilled;
          // Invalidate related queries after successful update
          dispatch(scheduleApi.util.invalidateTags(['Workload', 'Members']));
        } catch (error) {
          console.error('Failed to update resource allocation:', error);
        }
      },
    }),

    rebalanceWorkload: builder.mutation<IServerResponse<any>, RebalanceRequest>({
      query: ({ memberIds, strategy = 'even', maxUtilization = 100 }) => ({
        url: '/rebalance',
        method: 'POST',
        body: {
          memberIds,
          strategy,
          maxUtilization,
        },
      }),
      invalidatesTags: ['Workload', 'Members', 'Allocation'],
    }),

    fetchCapacityReport: builder.query<IServerResponse<any>, CapacityReportRequest>({
      query: ({ startDate, endDate, teamId }) => {
        const params = new URLSearchParams({
          startDate,
          endDate,
        });
        if (teamId) params.append('teamId', teamId);

        return `/capacity-report?${params.toString()}`;
      },
      providesTags: ['CapacityReport'],
    }),

    fetchResourceConflicts: builder.query<IServerResponse<any>, void>({
      query: () => '/conflicts',
      providesTags: ['Conflicts'],
    }),

    // Bulk operations
    bulkUpdateAllocations: builder.mutation<IServerResponse<any>, ResourceAllocation[]>({
      query: allocations => ({
        url: '/allocations/bulk',
        method: 'PUT',
        body: { allocations },
      }),
      invalidatesTags: ['Workload', 'Members', 'Allocation'],
    }),

    // Analytics endpoints
    fetchUtilizationAnalytics: builder.query<
      IServerResponse<any>,
      { startDate: string; endDate: string }
    >({
      query: ({ startDate, endDate }) => {
        const params = new URLSearchParams({ startDate, endDate });
        return `/analytics/utilization?${params.toString()}`;
      },
      providesTags: ['Workload'],
    }),

    fetchProjectTimeline: builder.query<IServerResponse<any>, { projectId: string }>({
      query: ({ projectId }) => `/timeline/project/${projectId}`,
      providesTags: (result, error, { projectId }) => [
        { type: 'MemberProjects' as const, id: projectId },
      ],
    }),

    // Real-time updates (for WebSocket integration)
    subscribeToWorkloadUpdates: builder.query<any, { memberId?: string }>({
      query: ({ memberId }) => ({
        url: `/subscribe/workload${memberId ? `?memberId=${memberId}` : ''}`,
        method: 'GET',
      }),
      providesTags: ['Workload'],
      // This would be used with WebSocket integration
      keepUnusedDataFor: 0, // Don't cache subscription data
    }),

    // ============================================
    // Capacity Management Endpoints (NEW)
    // ============================================
    fetchDailyCapacity: builder.query<
      IServerResponse<any[]>,
      { startDate: string; endDate: string; teamMemberId?: string }
    >({
      query: ({ startDate, endDate, teamMemberId }) => {
        const params = new URLSearchParams();
        params.append('startDate', startDate);
        params.append('endDate', endDate);
        if (teamMemberId) params.append('teamMemberId', teamMemberId);
        return `/capacity/daily?${params.toString()}`;
      },
      providesTags: ['Capacity'],
    }),

    fetchCapacitySummary: builder.query<
      IServerResponse<any>,
      { startDate: string; endDate: string }
    >({
      query: ({ startDate, endDate }) =>
        `/capacity/summary?startDate=${startDate}&endDate=${endDate}`,
      providesTags: ['Capacity'],
    }),

    fetchCapacityConflicts: builder.query<
      IServerResponse<any[]>,
      { startDate: string; endDate: string }
    >({
      query: ({ startDate, endDate }) =>
        `/capacity/conflicts?startDate=${startDate}&endDate=${endDate}`,
      providesTags: ['Capacity'],
    }),

    // Member Schedule Summary
    fetchMemberScheduleSummary: builder.query<
      IServerResponse<any>,
      { memberId: string; startDate: string; endDate: string; projectId?: string }
    >({
      query: ({ memberId, startDate, endDate, projectId }) => {
        const params = new URLSearchParams();
        params.append('startDate', startDate);
        params.append('endDate', endDate);
        if (projectId) params.append('projectId', projectId);
        return `/members/${memberId}/summary?${params.toString()}`;
      },
      providesTags: ['Members'],
    }),

    // Fetch tasks for a specific project and member (old schedule controller)
    // Note: This uses the OLD schedule API at /api/schedule-gannt (not v2)
    fetchProjectMemberTasks: builder.query<
      IServerResponse<any>,
      { projectId: string; memberId: string; startDate?: string; endDate?: string; group?: string }
    >({
      query: ({ projectId, memberId, startDate, endDate, group }) => {
        const params = new URLSearchParams();
        // Member filtering is done via 'members' query param (space-separated member IDs)
        params.append('members', memberId);
        if (startDate) params.append('startDate', startDate);
        if (endDate) params.append('endDate', endDate);
        if (group) params.append('group', group);
        // Use the old schedule API endpoint - need to go up one level from schedule-gannt-v2 to schedule-gannt
        return `/../schedule-gannt/tasks-by-member/${projectId}?${params.toString()}`;
      },
      providesTags: ['TaskTimeline'],
    }),
  }),
});

export const {
  // Settings hooks
  useFetchScheduleSettingsQuery,
  useFetchWorkingCalendarQuery,
  useUpdateScheduleSettingsMutation,

  // Date and timeline hooks
  useFetchScheduleDatesQuery,
  useLazyFetchScheduleDatesQuery,

  // Members and projects hooks
  useFetchScheduleMembersQuery,
  useFetchMemberProjectsQuery,
  useLazyFetchMemberProjectsQuery,

  // Schedule submission hooks
  useSubmitScheduleDataMutation,

  // Task Timeline hooks (NEW)
  useFetchTaskTimelineQuery,
  useLazyFetchTaskTimelineQuery,
  useUpdateTaskDatesMutation,

  // Project Timeline hooks (Portfolio View, NEW)
  useFetchProjectsTimelineQuery,
  useUpdateProjectTimelineDatesMutation,
  useFetchTaskConflictsQuery,
  useLazyFetchTaskConflictsQuery,

  // Time-Off hooks (NEW)
  useFetchTimeOffQuery,
  useLazyFetchTimeOffQuery,
  useFetchTimeOffSummaryQuery,
  useCreateTimeOffMutation,
  useUpdateTimeOffMutation,
  useDeleteTimeOffMutation,
  useCancelTimeOffMutation,
  useApproveTimeOffMutation,
  useRejectTimeOffMutation,
  useFetchTimeOffPendingCountQuery,
  useFetchTimeOffCancelPreviewQuery,
  useFetchTimeOffAffectedTasksQuery,
  useLazyFetchTimeOffAffectedTasksQuery,
  useFetchTimeOffConflictsQuery,
  useResolveTimeOffMutation,

  // Resource Management & Workload hooks
  useFetchMemberWorkloadQuery,
  useLazyFetchMemberWorkloadQuery,
  useUpdateResourceAllocationMutation,
  useRebalanceWorkloadMutation,
  useFetchCapacityReportQuery,
  useLazyFetchCapacityReportQuery,
  useFetchResourceConflictsQuery,

  // Bulk operations hooks
  useBulkUpdateAllocationsMutation,

  // Analytics hooks
  useFetchUtilizationAnalyticsQuery,
  useFetchProjectTimelineQuery,

  // Real-time hooks
  useSubscribeToWorkloadUpdatesQuery,

  // Capacity Management hooks (NEW)
  useFetchDailyCapacityQuery,
  useLazyFetchDailyCapacityQuery,
  useFetchCapacitySummaryQuery,
  useFetchCapacityConflictsQuery,

  // Member Schedule Summary hooks
  useFetchMemberScheduleSummaryQuery,
  useLazyFetchMemberScheduleSummaryQuery,

  // Project Member Tasks hooks
  useFetchProjectMemberTasksQuery,
  useLazyFetchProjectMemberTasksQuery,
} = scheduleApi;

// Export the reducer
export default scheduleApi.reducer;

// Export util for manual cache management
export const {
  util: scheduleApiUtil,
  endpoints: scheduleApiEndpoints,
  reducerPath: scheduleApiReducerPath,
} = scheduleApi;
