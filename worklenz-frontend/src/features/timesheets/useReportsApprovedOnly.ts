import { useGetCapabilitiesQuery } from '@/api/timesheets/timesheets.api';

/** True while the organization's reports count approved time only. False until known. */
export const useReportsApprovedOnly = (): boolean =>
  useGetCapabilitiesQuery(undefined, { refetchOnMountOrArgChange: 60 }).data?.reportsApprovedOnly ===
  true;
