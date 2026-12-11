import { TFunction } from 'i18next';
import { message } from '@/shared/antd-imports';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { projectMembersApiService } from '@/api/project-members/project-members.api.service';

const TEAM_INVITE_KEY = 'pendingTeamInvite';
const PROJECT_INVITE_KEY = 'pendingProjectInvite';

const sendTeamInvite = async (t: TFunction) => {
  const stored = localStorage.getItem(TEAM_INVITE_KEY);
  if (!stored) return;

  try {
    const res = await teamMembersApiService.createTeamMember(JSON.parse(stored));
    if (res.done) {
      message.success(
        t('memberDeactivatedInviteSent', {
          defaultValue: 'Member deactivated. Invitation sent successfully.',
        })
      );
      localStorage.removeItem(TEAM_INVITE_KEY);
    }
  } catch {
    localStorage.removeItem(TEAM_INVITE_KEY);
  }
};

const sendProjectInvite = async (t: TFunction) => {
  const stored = localStorage.getItem(PROJECT_INVITE_KEY);
  if (!stored) return;

  try {
    const invite = JSON.parse(stored);
    await Promise.all(
      invite.emails.map((email: string) =>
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
    message.success(
      t('memberDeactivatedProjectInviteSent', {
        defaultValue: 'Member deactivated. Project invitation sent for {projectName}.',
        projectName: invite.projectName,
      })
    );
    localStorage.removeItem(PROJECT_INVITE_KEY);
  } catch {
    localStorage.removeItem(PROJECT_INVITE_KEY);
  }
};

/** Sends invitations that were parked because the team had no free seat. */
export const sendPendingInvites = async (t: TFunction) => {
  await sendTeamInvite(t);
  await sendProjectInvite(t);
};
