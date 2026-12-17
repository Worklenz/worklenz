import { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, ExclamationCircleFilled, Flex, Tooltip, Typography } from '@/shared/antd-imports';
import PinRouteToNavbarButton from '@components/PinRouteToNavbarButton';
import RefreshButton from '@/components/common/refresh-button/RefreshButton';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { colors } from '@/styles/colors';
import { hasReachedSeatLimit } from '@/utils/subscription-utils';
import InviteMembersButton from './InviteMembersButton';

interface TeamMembersHeaderProps {
  total: number;
  isLoading: boolean;
  onRefresh: () => void;
  /** Search and filter controls, placed between refresh and the invite button. */
  children?: ReactNode;
}

/** Member count and seat usage on the left, page actions on the right. */
const TeamMembersHeader = ({ total, isLoading, onRefresh, children }: TeamMembersHeaderProps) => {
  const { t } = useTranslation('settings/team-members');
  const session = useAuthService().getCurrentSession();
  const billingInfo = useAppSelector(state => state.adminCenterReducer.billingInfo);

  const usedSeats = billingInfo?.total_used ?? 0;
  const totalSeats = billingInfo?.effective_seat_limit ?? billingInfo?.total_seats ?? 0;
  const isOverSeatLimit = totalSeats > 0 && usedSeats > totalSeats;

  return (
    <Flex justify="space-between" align="center" wrap="wrap" gap={8} style={{ paddingBlock: 12 }}>
      <div>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {total}{' '}
          {t('membersCount', {
            count: total,
            defaultValue: 'Members',
            defaultValue_one: 'Member',
            defaultValue_other: 'Members',
          })}
        </Typography.Title>
        <Flex align="center" gap={4}>
          <Typography.Text type="secondary" style={{ fontSize: 13, fontWeight: 400 }}>
            {totalSeats > 0
              ? t('seatUsageWithLimitText', {
                  defaultValue: '{{used}} of {{total}} seats used',
                  used: Math.min(usedSeats, totalSeats),
                  total: totalSeats,
                })
              : t('seatUsageText', { defaultValue: '{{used}} seats used', used: usedSeats })}
          </Typography.Text>
          {isOverSeatLimit && (
            <Tooltip
              title={t('seatUsageOverLimitTooltip', {
                defaultValue:
                  'Current members exceed your plan limit. Deactivated members are not counted toward your seat usage.',
              })}
            >
              <ExclamationCircleFilled style={{ color: colors.vibrantOrange, fontSize: 14 }} />
            </Tooltip>
          )}
        </Flex>
      </div>
      <Flex gap={8} align="center" justify="flex-end" wrap="wrap">
        <RefreshButton
          label={t('pinTooltip', { defaultValue: 'Refresh member list' })}
          isRefreshing={isLoading}
          onClick={onRefresh}
        />
        {children}
        <InviteMembersButton
          isRestricted={Boolean(session?.is_expired)}
          hasReachedSeatLimit={hasReachedSeatLimit(session, billingInfo)}
          isAppSumoUser={billingInfo?.subscription_type?.toLowerCase().includes('appsumo') ?? false}
          usedSeats={usedSeats}
          totalSeats={totalSeats}
        />
        <PinRouteToNavbarButton
          name={t('title', { defaultValue: 'Team Members' })}
          path="/worklenz/settings/team-members"
          adminOnly={false}
        />
      </Flex>
    </Flex>
  );
};

export default TeamMembersHeader;
