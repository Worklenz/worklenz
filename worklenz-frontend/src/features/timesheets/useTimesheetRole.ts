import { useGetCapabilitiesQuery } from '@/api/timesheets/timesheets.api';
import type { NoTimesheetReason } from '@/types/timesheets/timesheets.types';

export interface TimesheetRole {
  /** True until the first answer arrives. Every flag below is false while loading. */
  isLoading: boolean;
  isError: boolean;
  hasTimesheet: boolean;
  isApprover: boolean;
  canManageApprovers: boolean;
  isOrgAdmin: boolean;
  approvalsLocked: boolean;
  /** Set only when the server says there is no timesheet. */
  noTimesheetReason?: NoTimesheetReason;
  refetch: () => void;
}

/**
 * What the current person can see in Timesheets. Reads only GET /timesheets/me/capabilities
 * (Prompt 4, decision 3): components never check roles themselves.
 */
export function useTimesheetRole(options: { skip?: boolean } = {}): TimesheetRole {
  const { data, isLoading, isError, refetch } = useGetCapabilitiesQuery(undefined, {
    skip: options.skip,
    refetchOnMountOrArgChange: 60,
  });
  return {
    isLoading,
    isError,
    hasTimesheet: data?.hasTimesheet ?? false,
    isApprover: data?.isApprover ?? false,
    canManageApprovers: data?.canManageApprovers ?? false,
    isOrgAdmin: data?.isOrgAdmin ?? false,
    approvalsLocked: data?.approvalsLocked ?? false,
    noTimesheetReason: data?.reason,
    refetch,
  };
}

/** A timesheet of their own, or weeks to approve. Approvals locked by the plan leave only the former. */
export const canOpenTimesheets = (role: Pick<TimesheetRole, 'hasTimesheet' | 'isApprover' | 'approvalsLocked'>): boolean =>
  role.hasTimesheet || (role.isApprover && !role.approvalsLocked);
