import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import config from '@/config/env';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import {
  ICellInput,
  IEntryInput,
  IMyTimesheetWeek,
  ISaveCellsResponse,
  ITimesheetCapabilities,
} from '@/types/timesheets/timesheets.types';
import { ensureCsrfToken, getCsrfToken } from '../api-client';

const rootUrl = '/timesheets';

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
  tagTypes: ['TimesheetCapabilities', 'MyWeek'],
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
  }),
});

export const { useGetCapabilitiesQuery, useGetMyWeekQuery, useLazyGetMyWeekQuery, useSaveCellsMutation } = timesheetsApi;
export const { useSubmitWeekMutation, useRecallWeekMutation } = timesheetsApi;
export const { useCreateEntryMutation, useUpdateEntryMutation, useDeleteEntryMutation } = timesheetsApi;
