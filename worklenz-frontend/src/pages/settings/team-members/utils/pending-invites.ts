import { TFunction } from 'i18next';
import { message } from '@/shared/antd-imports';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { projectMembersApiService } from '@/api/project-members/project-members.api.service';
import { ITeamMemberCreateRequest } from '@/types/teamMembers/team-member-create-request';
import logger from '@/utils/errorLogger';
import {
  parkInvite,
  PENDING_PROJECT_INVITE_KEY,
  PENDING_TEAM_INVITE_KEY,
  readParkedInvite,
} from '@/utils/pending-invite-storage';

interface IProjectInvite {
  emails: string[];
  access?: string;
  projectId: string;
  projectName?: string;
}

// A failed invitation stays parked so the next deactivation can retry it.
const sendTeamInvite = async (t: TFunction, teamId?: string) => {
  const parked = readParkedInvite<ITeamMemberCreateRequest>(PENDING_TEAM_INVITE_KEY, teamId);
  if (!parked) return;

  try {
    const res = await teamMembersApiService.createTeamMember(parked.invite);
    if (res.done) {
      localStorage.removeItem(PENDING_TEAM_INVITE_KEY);
      message.success(
        t('memberDeactivatedInviteSent', {
          defaultValue: 'Member deactivated. Invitation sent successfully.',
        })
      );
      return;
    }
  } catch (error) {
    logger.error('Failed to send the pending team invitation:', error);
  }

  message.error(
    t('createMemberErrorMessage', {
      defaultValue: 'Failed to add team member. Please try again.',
    })
  );
};

const sendProjectInvite = async (t: TFunction, teamId?: string) => {
  const parked = readParkedInvite<IProjectInvite>(PENDING_PROJECT_INVITE_KEY, teamId);
  if (!parked) return;

  const { invite } = parked;
  // Link generation parks an invitation without any address to send to.
  if (!invite.emails?.length) {
    localStorage.removeItem(PENDING_PROJECT_INVITE_KEY);
    return;
  }

  const sent = await Promise.all(
    invite.emails.map(async email => {
      try {
        const res = await projectMembersApiService.inviteByEmail({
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
        });
        return res.done;
      } catch (error) {
        logger.error('Failed to send a pending project invitation:', error);
        return false;
      }
    })
  );
  const failed = invite.emails.filter((_, index) => !sent[index]);

  if (!failed.length) {
    localStorage.removeItem(PENDING_PROJECT_INVITE_KEY);
    message.success(
      t('memberDeactivatedProjectInviteSent', {
        defaultValue: 'Member deactivated. Project invitation sent for {{projectName}}.',
        projectName: invite.projectName,
      })
    );
    return;
  }

  parkInvite(PENDING_PROJECT_INVITE_KEY, { ...invite, emails: failed }, teamId, parked.savedAt);

  const successCount = invite.emails.length - failed.length;
  if (successCount > 0) {
    message.warning(
      t('projectInvite_partialSuccess', {
        defaultValue: '{{count}} project member(s) invited successfully. Failed: {{emails}}',
        count: successCount,
        emails: failed.join(', '),
      })
    );
  } else {
    message.error(
      t('projectInvite_inviteFailed', { defaultValue: 'Failed to invite project members' })
    );
  }
};

/** Sends this team's invitations that were parked because it had no free seat. */
export const sendPendingInvites = async (t: TFunction, teamId?: string) => {
  await sendTeamInvite(t, teamId);
  await sendProjectInvite(t, teamId);
};
