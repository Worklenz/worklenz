import { useRef } from 'react';
import { reportingTimeLogsApiService } from '@/api/reporting/reporting-time-logs.api.service';
import { ITimeLogsFilterRequest } from '@/types/reporting/time-logs.types';
import { getLastViewed, setLastViewed } from '@/utils/report-last-viewed';
import { useLatestRequest } from './useLatestRequest';

/**
 * What changed in the filtered entries since this viewer last saw them. The answer carries the
 * database snapshot to compare with next time, so the entries must be loaded after it: hold them
 * back while `loading` is true. A failure only costs the notice.
 */
export const useTimeLogChanges = (filters: ITimeLogsFilterRequest) => {
  // What was last seen is read once per set of filters, so asking again does not clear the notice.
  const seenRef = useRef<{ key: string; since?: string }>(undefined);
  const { body, loading } = useLatestRequest(
    filters,
    async request => {
      const key = `time-logs:${JSON.stringify(request)}`;
      if (seenRef.current?.key !== key) seenRef.current = { key, since: getLastViewed(key) };
      const res = await reportingTimeLogsApiService.getTimeLogChanges({
        ...request,
        changes_since: seenRef.current.since,
      });
      if (res.done && res.body?.view_snapshot) setLastViewed(key, res.body.view_snapshot);
      return res;
    },
    { enabled: true, errorLabel: 'Error fetching time log changes' }
  );

  return {
    loading,
    changed: loading ? 0 : (body?.changed_entries ?? 0),
    removed: loading ? 0 : (body?.removed_entries ?? 0),
  };
};
