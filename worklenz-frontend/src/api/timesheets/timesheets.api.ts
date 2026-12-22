import { createApi, fetchBaseQuery } from '@reduxjs/toolkit/query/react';
import config from '@/config/env';
import { API_BASE_URL } from '@/shared/constants';
import { IServerResponse } from '@/types/common.types';
import { IMyTimesheetWeek, ITimesheetCapabilities } from '@/types/timesheets/timesheets.types';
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
  }),
});

export const { useGetCapabilitiesQuery, useGetMyWeekQuery } = timesheetsApi;
