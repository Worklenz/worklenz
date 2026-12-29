import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import config from '@/config/env';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import {
  IApprovalDetail,
  IApprovalQueue,
  IApproverList,
  IApproveItem,
  IBulkResult,
  IComplianceReport,
  ICellInput,
  IEntryInput,
  IMemberSettingsPage,
  IMemberSettingUpdate,
  IMyTimesheetWeek,
  IRemindResult,
  ISaveCellsResponse,
  ITimesheetCapabilities,
  ITimesheetSettings,
  ITimesheetSettingsReply,
} from '@/types/timesheets/timesheets.types';
import { ensureCsrfToken, getCsrfToken } from '../api-client';

const rootUrl = '/timesheets';
const approvalsUrl = `${rootUrl}/approvals`;
const approversUrl = `${rootUrl}/approvers`;
const settingsUrl = `${rootUrl}/settings`;

/** A setting can change what any timesheet screen shows. */
const SETTINGS_TAGS = [
  'TimesheetSettings',
  'MemberSettings',
  'TimesheetCapabilities',
  'MyWeek',
  'ApprovalQueue',
  'ApprovalDetail',
  'PendingCount',
  'Approvers',
] as const;

/**
 * Every approver action reloads what it may have changed, after a refusal too, so a 409 leaves the
 * screen showing who decided.
 */
const APPROVAL_TAGS = ['ApprovalQueue', 'ApprovalDetail', 'PendingCount', 'MyWeek'] as const;

export const timesheetsApi = createApi({
  reducerPath: 'timesheetsApi',
  baseQuery: fetchBaseQuery({
    baseUrl: `${config.apiUrl}${API_BASE_URL}`,
    prepareHeaders: async headers => {
      let token = getCsrfToken();
      if (!token) {
        try {
          token = await ensureCsrfToken();
        } catch (error) {
          console.error('[CSRF] Failed to refresh CSRF token:', error);
        }
      }
      if (token) headers.set('X-CSRF-Token', token);
      headers.set('Content-Type', 'application/json');
      return headers;
    },
    credentials: 'include',
  }),
  tagTypes: ['TimesheetCapabilities', 'MyWeek', 'ApprovalQueue', 'ApprovalDetail', 'PendingCount', 'Approvers', 'TimesheetSettings', 'MemberSettings'],
  endpoints: builder => ({
    getCapabilities: builder.query<ITimesheetCapabilities, void>({
      query: () => `${rootUrl}/me/capabilities`,
      transformResponse: (response: IServerResponse<ITimesheetCapabilities>) => response.body,
      providesTags: ['TimesheetCapabilities'],
    }),
    /** `week` is any YYYY-MM-DD; the server snaps it to the week. Omit it for the current week. */
    getMyWeek: builder.query<IMyTimesheetWeek, string | undefined>({
      query: week => (week ? `${rootUrl}/my?week=${encodeURIComponent(week)}` : `${rootUrl}/my`),
      transformResponse: (response: IServerResponse<IMyTimesheetWeek>) => response.body,
      providesTags: (_result, _error, week) => [{ type: 'MyWeek', id: week ?? 'current' }],
    }),
    /**
     * Saves cells for one week. It does not touch the cache: the grid shows the new value itself and
     * refetches the week (debounced) so every total comes from the API.
     */
    saveCells: builder.mutation<ISaveCellsResponse, { week: string; cells: ICellInput[] }>({
      query: ({ week, cells }) => ({
        url: `${rootUrl}/my/${encodeURIComponent(week)}/cells`,
        method: 'PUT',
        body: { cells },
      }),
      transformResponse: (response: IServerResponse<ISaveCellsResponse>) => response.body,
    }),
    /** Submit and recall reload every cached week, also after a refusal, so a stale screen catches up. */
    submitWeek: builder.mutation<unknown, { week: string; note?: string; version?: number }>({
      query: ({ week, ...body }) => ({ url: `${rootUrl}/my/${encodeURIComponent(week)}/submit`, method: 'POST', body }),
      invalidatesTags: ['MyWeek'],
    }),
    recallWeek: builder.mutation<unknown, { week: string; version?: number }>({
      query: ({ week, ...body }) => ({ url: `${rootUrl}/my/${encodeURIComponent(week)}/recall`, method: 'POST', body }),
      invalidatesTags: ['MyWeek'],
    }),
    /** The drawer's writes. Like saveCells they leave the cache alone; the grid refetches, debounced. */
    createEntry: builder.mutation<unknown, IEntryInput>({
      query: body => ({ url: `${rootUrl}/my/entries`, method: 'POST', body }),
    }),
    updateEntry: builder.mutation<unknown, IEntryInput & { id: string }>({
      query: ({ id, ...body }) => ({ url: `${rootUrl}/my/entries/${id}`, method: 'PATCH', body }),
    }),
    deleteEntry: builder.mutation<unknown, string>({
      query: id => ({ url: `${rootUrl}/my/entries/${id}`, method: 'DELETE' }),
    }),
    getApprovalQueue: builder.query<IApprovalQueue, { week?: string; teamId?: string }>({
      query: ({ week, teamId }) => {
        const params = new URLSearchParams();
        if (week) params.set('week', week);
        if (teamId) params.set('teamId', teamId);
        const search = params.toString();
        return search ? `${approvalsUrl}?${search}` : approvalsUrl;
      },
      transformResponse: (response: IServerResponse<IApprovalQueue>) => response.body,
      providesTags: ['ApprovalQueue'],
    }),
    getApprovalDetail: builder.query<IApprovalDetail, string>({
      query: id => `${approvalsUrl}/${id}`,
      transformResponse: (response: IServerResponse<IApprovalDetail>) => response.body,
      providesTags: ['ApprovalDetail'],
    }),
    getPendingCount: builder.query<{ count: number }, void>({
      query: () => `${approvalsUrl}/pending-count`,
      transformResponse: (response: IServerResponse<{ count: number }>) => response.body,
      providesTags: ['PendingCount'],
    }),
    approveTimesheet: builder.mutation<unknown, IApproveItem & { confirmShort?: boolean }>({
      query: ({ id, ...body }) => ({ url: `${approvalsUrl}/${id}/approve`, method: 'POST', body }),
      invalidatesTags: [...APPROVAL_TAGS],
    }),
    rejectTimesheet: builder.mutation<unknown, { id: string; version: number; reason: string }>({
      query: ({ id, ...body }) => ({ url: `${approvalsUrl}/${id}/reject`, method: 'POST', body }),
      invalidatesTags: [...APPROVAL_TAGS],
    }),
    reopenTimesheet: builder.mutation<unknown, { id: string; version: number; reason: string }>({
      query: ({ id, ...body }) => ({ url: `${approvalsUrl}/${id}/reopen`, method: 'POST', body }),
      invalidatesTags: [...APPROVAL_TAGS],
    }),
    bulkApproveTimesheets: builder.mutation<{ results: IBulkResult[] }, { items: IApproveItem[]; confirmShort?: boolean }>({
      query: body => ({ url: `${approvalsUrl}/bulk-approve`, method: 'POST', body }),
      transformResponse: (response: IServerResponse<{ results: IBulkResult[] }>) => response.body,
      invalidatesTags: [...APPROVAL_TAGS],
    }),
    getTimesheetSettings: builder.query<ITimesheetSettingsReply, void>({
      query: () => settingsUrl,
      transformResponse: (response: IServerResponse<ITimesheetSettingsReply>) => response.body,
      providesTags: ['TimesheetSettings'],
    }),
    updateTimesheetSettings: builder.mutation<unknown, Partial<ITimesheetSettings>>({
      query: body => ({ url: settingsUrl, method: 'PUT', body }),
      invalidatesTags: [...SETTINGS_TAGS],
    }),
    getMemberSettings: builder.query<IMemberSettingsPage, { search: string; page: number; pageSize: number }>({
      query: ({ search, page, pageSize }) => {
        const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
        if (search) params.set('search', search);
        return `${settingsUrl}/members?${params.toString()}`;
      },
      transformResponse: (response: IServerResponse<IMemberSettingsPage>) => response.body,
      providesTags: ['MemberSettings'],
    }),
    updateMemberSettings: builder.mutation<unknown, IMemberSettingUpdate>({
      query: body => ({ url: `${settingsUrl}/members`, method: 'PUT', body }),
      invalidatesTags: [...SETTINGS_TAGS],
    }),
    getComplianceReport: builder.query<IComplianceReport, { from: string; to: string } | undefined>({
      query: range =>
        range
          ? `${rootUrl}/compliance?${new URLSearchParams(range).toString()}`
          : `${rootUrl}/compliance`,
      transformResponse: (response: IServerResponse<IComplianceReport>) => response.body,
    }),
    getApprovers: builder.query<IApproverList, void>({
      query: () => approversUrl,
      transformResponse: (response: IServerResponse<IApproverList>) => response.body,
      providesTags: ['Approvers'],
    }),
    /** Who may decide a week changes at once, so the queue and the badge reload too. */
    addApprover: builder.mutation<unknown, { userId: string; approverUserId: string }>({
      query: ({ userId, approverUserId }) => ({
        url: `${approversUrl}/${userId}`,
        method: 'POST',
        body: { approverUserId },
      }),
      invalidatesTags: ['Approvers', ...APPROVAL_TAGS],
    }),
    removeApprover: builder.mutation<unknown, { userId: string; approverUserId: string }>({
      query: ({ userId, approverUserId }) => ({
        url: `${approversUrl}/${userId}/${approverUserId}`,
        method: 'DELETE',
      }),
      invalidatesTags: ['Approvers', ...APPROVAL_TAGS],
    }),
    remindMembers: builder.mutation<{ results: IRemindResult[] }, { week: string; userIds: string[] }>({
      query: body => ({ url: `${approvalsUrl}/remind`, method: 'POST', body }),
      transformResponse: (response: IServerResponse<{ results: IRemindResult[] }>) => response.body,
      invalidatesTags: ['ApprovalQueue', 'ApprovalDetail'],
    }),
  }),
});

export const { useGetCapabilitiesQuery, useGetMyWeekQuery, useLazyGetMyWeekQuery, useSaveCellsMutation } = timesheetsApi;
export const { useSubmitWeekMutation, useRecallWeekMutation } = timesheetsApi;
export const { useCreateEntryMutation, useUpdateEntryMutation, useDeleteEntryMutation } = timesheetsApi;
export const { useGetApprovalQueueQuery, useGetApprovalDetailQuery, useGetPendingCountQuery } = timesheetsApi;
export const { useApproveTimesheetMutation, useRejectTimesheetMutation, useReopenTimesheetMutation } = timesheetsApi;
export const { useBulkApproveTimesheetsMutation, useRemindMembersMutation } = timesheetsApi;
export const { useGetTimesheetSettingsQuery, useUpdateTimesheetSettingsMutation } = timesheetsApi;
export const { useGetMemberSettingsQuery, useUpdateMemberSettingsMutation } = timesheetsApi;
export const { useGetComplianceReportQuery } = timesheetsApi;
export const { useGetApproversQuery, useAddApproverMutation, useRemoveApproverMutation } = timesheetsApi;
