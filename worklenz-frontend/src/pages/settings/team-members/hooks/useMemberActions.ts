import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { teamMembersApiService } from '@/api/team-members/teamMembers.api.service';
import { teamManagementApiService } from '@/api/team-management/team-management.api.service';
import { fetchBillingInfo, toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppSumoTracking } from '@/hooks/useAppSumoTracking';
import { useAuthService } from '@/hooks/useAuth';
import { AppSumoUpsellEvents } from '@/types/mixpanel-events.types';
import { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';
import logger from '@/utils/errorLogger';
import { sendPendingInvites } from '../utils/pending-invites';

export interface ISeatLimitData {
  current_members: number;
  plan_seat_limit: number;
  business_plan_limit: number;
  is_appsumo_user: boolean;
}

interface Options {
  reload: () => Promise<void>;
  onTeamLeadRemoved: (memberId: string, teamLeadId: null, teamLeadName: null) => void;
}

/** Row actions (activate, delete, remove team lead) and the seat limit modal. */
export const useMemberActions = ({ reload, onTeamLeadRemoved }: Options) => {
  const { t } = useTranslation('settings/team-members');
  const dispatch = useAppDispatch();
  const { trackAppSumoEvent } = useAppSumoTracking();
  const teamId = useAuthService().getCurrentSession()?.team_id;
  const billingInfo = useAppSelector(state => state.adminCenterReducer.billingInfo);
  const isAppSumoUser = billingInfo?.subscription_type?.toLowerCase().includes('appsumo') ?? false;

  const [isBusy, setIsBusy] = useState(false);
  const [seatLimitData, setSeatLimitData] = useState<ISeatLimitData | null>(null);

  const run = useCallback(async (action: () => Promise<void>) => {
    try {
      setIsBusy(true);
      await action();
    } catch (error) {
      logger.error('Error updating team member:', error);
    } finally {
      setIsBusy(false);
    }
  }, []);

  const toggleStatus = useCallback(
    (member: ITeamMemberViewModel) =>
      run(async () => {
        const res = await teamMembersApiService.toggleMemberActiveStatus(
          member.id || '',
          member.active as boolean,
          member.email || ''
        );

        if (!res.done) {
          const body = res.body as unknown as ISeatLimitData & { error_code?: string };
          if (body?.error_code === 'SEAT_LIMIT_EXCEEDED') setSeatLimitData(body);
          return;
        }

        // Deactivating frees a seat for any invitation that was waiting for one. Send it
        // first so the reload below includes the invited members. The status has already
        // changed, so reload even if sending throws.
        try {
          if (member.active) await sendPendingInvites(t, teamId);
        } finally {
          await reload();
          dispatch(fetchBillingInfo());
        }
      }),
    [run, reload, dispatch, t, teamId]
  );

  const deleteMember = useCallback(
    (member: ITeamMemberViewModel) =>
      run(async () => {
        if (!member.id) return;
        const res = await teamMembersApiService.delete(member.id);
        if (res.done) {
          await reload();
          dispatch(fetchBillingInfo());
        }
      }),
    [run, reload, dispatch]
  );

  const removeTeamLead = useCallback(
    (member: ITeamMemberViewModel) =>
      run(async () => {
        if (!member.id) return;
        const res = await teamManagementApiService.removeManagerAssignment(member.id);
        if (res.done) onTeamLeadRemoved(member.id, null, null);
      }),
    [run, onTeamLeadRemoved]
  );

  const upgradeFromSeatLimit = () => {
    setSeatLimitData(null);
    dispatch(toggleUpgradeModal('team_members_settings'));
  };

  const deactivateFromSeatLimit = () => {
    setSeatLimitData(null);
    if (isAppSumoUser) {
      trackAppSumoEvent(AppSumoUpsellEvents.SEAT_LIMIT_DEACTIVATE_CHOSEN, {
        feature: 'team_members',
      });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const closeSeatLimit = () => {
    setSeatLimitData(null);
    if (isAppSumoUser) {
      trackAppSumoEvent(AppSumoUpsellEvents.SEAT_LIMIT_INVITE_CANCELLED, {
        feature: 'team_members',
      });
    }
  };

  return {
    isBusy,
    toggleStatus,
    deleteMember,
    removeTeamLead,
    seatLimitData,
    upgradeFromSeatLimit,
    deactivateFromSeatLimit,
    closeSeatLimit,
  };
};
