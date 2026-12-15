import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import { ROLE_NAMES } from '@/types/roles/role.types';
import { canManageUserRole, getSessionRoleName } from '@/utils/role-permissions.utils';

export interface IViewer {
  roleName: ReturnType<typeof getSessionRoleName>;
  isOwner?: boolean;
  teamMemberId?: string;
}

/** Owners, admins and team leads cannot report to a team lead. */
export const isLeadershipRole = (roleName?: string): boolean =>
  roleName === 'Owner' || roleName === 'Admin' || roleName === 'Team Lead';

export const isPrivilegedViewer = (viewer: IViewer): boolean =>
  viewer.roleName === ROLE_NAMES.OWNER || viewer.roleName === ROLE_NAMES.ADMIN;

export const canManageMember = (viewer: IViewer, targetRole?: string): boolean => {
  if (viewer.roleName === ROLE_NAMES.ADMIN) {
    return targetRole?.toLowerCase() !== 'owner';
  }
  return canManageUserRole(viewer.roleName, targetRole, viewer.isOwner);
};

export const getMemberPermissions = (viewer: IViewer, member: ITeamMemberViewModel) => {
  const canManage = canManageMember(viewer, member.role_name);
  const isTargetOwner = member.role_name?.toLowerCase() === 'owner';
  // The team owner can edit their own details
  const isOwnerEditingSelf =
    viewer.roleName === ROLE_NAMES.OWNER && viewer.teamMemberId === member.id;

  return {
    canManage,
    canEdit: isOwnerEditingSelf || (canManage && !isTargetOwner),
    canDeactivateOrDelete: canManage && !isTargetOwner,
    canRename:
      isPrivilegedViewer(viewer) &&
      !member.pending_invitation &&
      (!isTargetOwner || isOwnerEditingSelf),
  };
};
