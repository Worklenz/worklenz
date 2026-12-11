import { TFunction } from 'i18next';
import { message } from '@/shared/antd-imports';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { projectMembersApiService } from '@/api/project-members/project-members.api.service';
import logger from '@/utils/errorLogger';

const TEAM_INVITE_KEY = 'pendingTeamInvite';
const PROJECT_INVITE_KEY = 'pendingProjectInvite';

/** Returns the parked invitation, discarding one that can no longer be read. */
const readInvite = (key: string) => {
  const stored = localStorage.getItem(key);
  if (!stored) return null;

  try {
    return JSON.parse(stored);
  } catch {
    localStorage.removeItem(key);
    return null;
  }
};

const sendTeamInvite = async (t: TFunction) => {
  const invite = readInvite(TEAM_INVITE_KEY);
  if (!invite) return;

  try {
    const res = await teamMembersApiService.createTeamMember(invite);
    if (res.done) {
      message.success(
        t('memberDeactivatedInviteSent', {
          defaultValue: 'Member deactivated. Invitation sent successfully.',
        })
      );
      localStorage.removeItem(TEAM_INVITE_KEY);
    }
  } catch (error) {
    // Stays parked so the next freed seat can retry it.
    logger.error('Failed to send the pending team invitation:', error);
  }
};

const sendProjectInvite = async (t: TFunction) => {
  const invite = readInvite(PROJECT_INVITE_KEY);
  if (!invite) return;
  if (!Array.isArray(invite.emails)) {
    localStorage.removeItem(PROJECT_INVITE_KEY);
    return;
  }

  const emails: string[] = invite.emails;
  const results = await Promise.allSettled(
    emails.map(async email =>
      projectMembersApiService.inviteByEmail({
        email: email.trim(),
        project_id: invite.projectId,
        role_name:
          invite.access === 'team-lead'
            ? 'TEAM_LEAD'
            : invite.access === 'admin'
              ? 'ADMIN'
              : 'MEMBER',
        is_admin: invite.access === 'admin',
        access_level: invite.access === 'guest' ? 'GUEST' : undefined,
      })
    )
  );
  const unsent = emails.filter((_, index) => {
    const result = results[index];
    return result.status === 'rejected' || !result.value.done;
  });

  if (unsent.length) {
    // Only the addresses that did not go through are retried.
    localStorage.setItem(PROJECT_INVITE_KEY, JSON.stringify({ ...invite, emails: unsent }));
    return;
  }

  message.success(
    t('memberDeactivatedProjectInviteSent', {
      defaultValue: 'Member deactivated. Project invitation sent for {projectName}.',
      projectName: invite.projectName,
    })
  );
  localStorage.removeItem(PROJECT_INVITE_KEY);
};

/** Sends invitations that were parked because the team had no free seat. */
export const sendPendingInvites = async (t: TFunction) => {
  await sendTeamInvite(t);
  await sendProjectInvite(t);
};
