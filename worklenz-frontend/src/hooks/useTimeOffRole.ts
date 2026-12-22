import { getUserSession } from '@/utils/session-helper';
import { getSessionRoleName } from '@/utils/role-permissions.utils';
import { ROLE_NAMES } from '@/types/roles/role.types';

/**
 * Who the current user is for time off.
 *
 * Only Owner and Admin approve requests and see everyone's time off. Everyone else, Team Leads
 * included, requests their own and sees their own. The server enforces this; the UI only hides
 * what would be refused.
 */
export const useTimeOffRole = () => {
  const session = getUserSession();
  const role = getSessionRoleName(session);
  return {
    isApprover: role === ROLE_NAMES.OWNER || role === ROLE_NAMES.ADMIN,
    ownMemberId: session?.team_member_id ?? null,
    ownName: session?.name ?? '',
    ownEmail: session?.email,
  };
};
