import { useAuthService } from '@/hooks/useAuth';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import { useGetPortalStaffAccessQuery } from '@/api/client-portal/portal-access-api';
import { isSessionGuest } from '@/utils/guest-session';
import { canUseFeature } from '@/utils/subscription-utils';

/** Somebody can be made account owner while signed in, so the open app asks again this often. */
const REFRESH_SECONDS = 300;

/**
 * What the signed-in member may do in the Client Portal admin area. Owners and Admins are known from
 * the session. Only other members are looked up, and only where the answer can be yes.
 */
export const usePortalStaffAccess = () => {
  const { isAuthenticated, isAdmin, isFreePlan } = useAuthStatus();
  const session = useAuthService().getCurrentSession();
  const canBeAccountOwner =
    isAuthenticated &&
    !isAdmin &&
    !isFreePlan &&
    Boolean(session?.team_id) &&
    !isSessionGuest(session) &&
    canUseFeature(session, 'client_portal');

  // Keyed by workspace, so switching workspace never reuses the previous answer.
  const query = useGetPortalStaffAccessQuery(session?.team_id ?? '', {
    skip: !canBeAccountOwner,
    refetchOnMountOrArgChange: REFRESH_SECONDS,
    pollingInterval: REFRESH_SECONDS * 1000,
    skipPollingIfUnfocused: true,
  });

  const isAccountOwner = canBeAccountOwner && query.currentData?.body?.access === 'account_owner';

  // The query asks again for an answer this old, but only after the first render.
  const isOutdated =
    !query.isError && Date.now() - (query.fulfilledTimeStamp ?? 0) >= REFRESH_SECONDS * 1000;

  return {
    isAdmin,
    isAccountOwner,
    // An earlier "none" does not count while a newer answer is on its way or about to be asked for.
    isLoading:
      canBeAccountOwner &&
      !isAccountOwner &&
      (query.isFetching || isOutdated || (!query.currentData && !query.isError)),
    isError: canBeAccountOwner && !query.currentData && !query.isFetching && query.isError,
    retry: () => void query.refetch(),
  };
};
