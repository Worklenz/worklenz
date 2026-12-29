import { useAuthService } from '@/hooks/useAuth';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import { useGetPortalStaffAccessQuery } from '@/api/client-portal/portal-access-api';
import { isSessionGuest } from '@/utils/guest-session';
import { canUseFeature } from '@/utils/subscription-utils';

/** How long an answer is reused before a newly opened page asks again. */
const MAX_AGE_SECONDS = 300;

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
    refetchOnMountOrArgChange: MAX_AGE_SECONDS,
  });

  return {
    isAdmin,
    isAccountOwner: canBeAccountOwner && query.currentData?.body?.access === 'account_owner',
    isLoading: canBeAccountOwner && !query.currentData && !query.isError,
    isError: canBeAccountOwner && !query.currentData && query.isError,
    retry: () => void query.refetch(),
  };
};
