import { TFunction } from 'i18next';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parkInvite,
  PENDING_PROJECT_INVITE_KEY as PROJECT_KEY,
  PENDING_TEAM_INVITE_KEY as TEAM_KEY,
  readParkedInvite,
} from '@/utils/pending-invite-storage';
import { sendPendingInvites } from './pending-invites';

const { createTeamMember, inviteByEmail, toast } = vi.hoisted(() => ({
  createTeamMember: vi.fn(),
  inviteByEmail: vi.fn(),
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

vi.mock('@/api/team-members/teamMembers.api.service', () => ({
  teamMembersApiService: { createTeamMember },
}));
vi.mock('@/api/project-members/project-members.api.service', () => ({
  projectMembersApiService: { inviteByEmail },
}));
vi.mock('@/shared/antd-imports', () => ({ message: toast }));
vi.mock('@/utils/errorLogger', () => ({ default: { error: vi.fn() } }));

const t = ((key: string) => key) as unknown as TFunction;
const teamInvite = { emails: ['a@example.com'] };
const projectInvite = {
  projectId: 'p1',
  access: 'admin',
  emails: [' a@example.com ', 'b@x.com'],
};
const send = () => sendPendingInvites(t, 't1');

describe('sendPendingInvites', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    createTeamMember.mockReset().mockResolvedValue({ done: true });
    inviteByEmail.mockReset().mockResolvedValue({ done: true });
  });

  it('does nothing without a parked invitation', async () => {
    await send();

    expect(createTeamMember).not.toHaveBeenCalled();
    expect(inviteByEmail).not.toHaveBeenCalled();
  });

  it('sends a parked team invitation once', async () => {
    parkInvite(TEAM_KEY, teamInvite, 't1');

    await send();
    await send();

    expect(createTeamMember).toHaveBeenCalledTimes(1);
    expect(createTeamMember).toHaveBeenCalledWith(teamInvite);
    expect(localStorage.getItem(TEAM_KEY)).toBeNull();
  });

  it.each([
    ['the server rejects', () => createTeamMember.mockResolvedValue({ done: false })],
    ['the request fails', () => createTeamMember.mockRejectedValue(new Error('offline'))],
  ])('keeps a team invitation when %s', async (_, arrange) => {
    arrange();
    parkInvite(TEAM_KEY, teamInvite, 't1');

    await send();

    expect(readParkedInvite(TEAM_KEY, 't1')?.invite).toEqual(teamInvite);
    expect(toast.error).toHaveBeenCalled();
  });

  it('invites each email to the parked project with the matching role', async () => {
    parkInvite(PROJECT_KEY, projectInvite, 't1');

    await send();

    expect(inviteByEmail).toHaveBeenCalledTimes(2);
    expect(inviteByEmail).toHaveBeenNthCalledWith(1, {
      email: 'a@example.com',
      project_id: 'p1',
      role_name: 'ADMIN',
      is_admin: true,
      access_level: undefined,
    });
    expect(localStorage.getItem(PROJECT_KEY)).toBeNull();
  });

  it.each([
    ['rejected', () => inviteByEmail.mockResolvedValueOnce({ done: false })],
    ['not delivered', () => inviteByEmail.mockRejectedValueOnce(new Error('offline'))],
  ])('keeps only the project emails that were %s', async (_, arrange) => {
    arrange();
    parkInvite(PROJECT_KEY, projectInvite, 't1');

    await send();

    expect(readParkedInvite(PROJECT_KEY, 't1')?.invite).toEqual({
      ...projectInvite,
      emails: [' a@example.com '],
    });
    expect(toast.warning).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('leaves an invitation that belongs to another team', async () => {
    parkInvite(TEAM_KEY, teamInvite, 't2');

    await send();

    expect(createTeamMember).not.toHaveBeenCalled();
    expect(localStorage.getItem(TEAM_KEY)).not.toBeNull();
  });

  it.each([
    ['unreadable', 'not json'],
    ['saved without a team', JSON.stringify(teamInvite)],
    [
      'older than a week',
      JSON.stringify({ teamId: 't1', savedAt: Date.now() - 8 * 86_400_000, invite: teamInvite }),
    ],
  ])('discards an invitation that is %s', async (_, raw) => {
    localStorage.setItem(TEAM_KEY, raw);

    await send();

    expect(createTeamMember).not.toHaveBeenCalled();
    expect(localStorage.getItem(TEAM_KEY)).toBeNull();
  });
});
