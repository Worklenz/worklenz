import { TFunction } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendPendingInvites } from './pending-invites';

const { createTeamMember, inviteByEmail } = vi.hoisted(() => ({
  createTeamMember: vi.fn(),
  inviteByEmail: vi.fn(),
}));

vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { createTeamMember },
}));
vi.mock('@/api/project-members/project-members.api.service', () => ({
  projectMembersApiService: { inviteByEmail },
}));
vi.mock('@/shared/antd-imports', () => ({ message: { success: vi.fn() } }));
vi.mock('@/utils/errorLogger', () => ({ default: { error: vi.fn() } }));

const t = ((key: string) => key) as unknown as TFunction;

describe('sendPendingInvites', () => {
  beforeEach(() => {
    localStorage.clear();
    createTeamMember.mockReset().mockResolvedValue({ done: true });
    inviteByEmail.mockReset().mockResolvedValue({ done: true });
  });

  it('does nothing without a parked invitation', async () => {
    await sendPendingInvites(t);

    expect(createTeamMember).not.toHaveBeenCalled();
    expect(inviteByEmail).not.toHaveBeenCalled();
  });

  it('sends a parked team invitation once', async () => {
    localStorage.setItem('pendingTeamInvite', '{"emails":["a@example.com"]}');

    await sendPendingInvites(t);

    expect(createTeamMember).toHaveBeenCalledWith({ emails: ['a@example.com'] });
    expect(localStorage.getItem('pendingTeamInvite')).toBeNull();
  });

  it('keeps a team invitation the server rejected', async () => {
    createTeamMember.mockResolvedValue({ done: false });
    localStorage.setItem('pendingTeamInvite', '{"emails":[]}');

    await sendPendingInvites(t);

    expect(localStorage.getItem('pendingTeamInvite')).not.toBeNull();
  });

  it('invites each email to the parked project with the matching role', async () => {
    localStorage.setItem(
      'pendingProjectInvite',
      JSON.stringify({ projectId: 'p1', access: 'admin', emails: [' a@example.com ', 'b@x.com'] })
    );

    await sendPendingInvites(t);

    expect(inviteByEmail).toHaveBeenCalledTimes(2);
    expect(inviteByEmail).toHaveBeenNthCalledWith(1, {
      email: 'a@example.com',
      project_id: 'p1',
      role_name: 'ADMIN',
      is_admin: true,
      access_level: undefined,
    });
    expect(localStorage.getItem('pendingProjectInvite')).toBeNull();
  });

  it('keeps a team invitation when the request fails', async () => {
    createTeamMember.mockRejectedValue(new Error('offline'));
    localStorage.setItem('pendingTeamInvite', '{"emails":["a@example.com"]}');

    await sendPendingInvites(t);

    expect(localStorage.getItem('pendingTeamInvite')).not.toBeNull();
  });

  it('keeps only the project emails that did not go through', async () => {
    inviteByEmail
      .mockResolvedValueOnce({ done: true })
      .mockResolvedValueOnce({ done: false })
      .mockRejectedValueOnce(new Error('offline'));
    localStorage.setItem(
      'pendingProjectInvite',
      JSON.stringify({ projectId: 'p1', emails: ['a@x.com', 'b@x.com', 'c@x.com'] })
    );

    await sendPendingInvites(t);

    expect(JSON.parse(localStorage.getItem('pendingProjectInvite')!)).toEqual({
      projectId: 'p1',
      emails: ['b@x.com', 'c@x.com'],
    });
  });

  it('discards an unreadable invitation', async () => {
    localStorage.setItem('pendingTeamInvite', 'not json');

    await sendPendingInvites(t);

    expect(localStorage.getItem('pendingTeamInvite')).toBeNull();
  });
});
