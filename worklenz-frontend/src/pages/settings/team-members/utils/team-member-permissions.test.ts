import { describe, expect, it } from 'vitest';
import {
  canManageMember,
  getMemberPermissions,
  isLeadershipRole,
  isPrivilegedViewer,
  IViewer,
} from './team-member-permissions';

const owner: IViewer = { roleName: 'Owner', isOwner: true, teamMemberId: 'me' };
const admin: IViewer = { roleName: 'Admin', teamMemberId: 'admin' };
const member: IViewer = { roleName: 'Member', teamMemberId: 'someone' };

describe('team member permissions', () => {
  it('treats owners, admins and team leads as leadership', () => {
    expect(['Owner', 'Admin', 'Team Lead'].every(isLeadershipRole)).toBe(true);
    expect(isLeadershipRole('Member')).toBe(false);
  });

  it('treats only owners and admins as privileged', () => {
    expect(isPrivilegedViewer(owner)).toBe(true);
    expect(isPrivilegedViewer(admin)).toBe(true);
    expect(isPrivilegedViewer(member)).toBe(false);
  });

  it('stops admins managing the owner and members managing anyone', () => {
    expect(canManageMember(admin, 'Owner')).toBe(false);
    expect(canManageMember(admin, 'Admin')).toBe(true);
    expect(canManageMember(member, 'Member')).toBe(false);
  });

  it('lets the owner edit and rename themselves but not deactivate themselves', () => {
    expect(getMemberPermissions(owner, { id: 'me', role_name: 'Owner' })).toMatchObject({
      canEdit: true,
      canRename: true,
      canDeactivateOrDelete: false,
    });
  });

  it('lets an admin edit and deactivate a member', () => {
    expect(getMemberPermissions(admin, { id: 'x', role_name: 'Member' })).toEqual({
      canManage: true,
      canEdit: true,
      canDeactivateOrDelete: true,
      canRename: true,
    });
  });

  it('does not offer rename while an invitation is pending', () => {
    const pending = { id: 'x', role_name: 'Member', pending_invitation: true };
    expect(getMemberPermissions(admin, pending).canRename).toBe(false);
  });
});
