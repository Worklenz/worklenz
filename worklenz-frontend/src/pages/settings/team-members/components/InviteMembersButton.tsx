import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Popover, Tooltip, Typography } from '@/shared/antd-imports';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { toggleInviteMemberDrawer } from '@features/settings/member/memberSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSumoTracking } from '@/hooks/useAppSumoTracking';
import { AppSumoUpsellEvents } from '@/types/mixpanel-events.types';

interface InviteMembersButtonProps {
  isRestricted: boolean;
  hasReachedSeatLimit: boolean;
  isAppSumoUser: boolean;
  usedSeats: number;
  totalSeats: number;
}

/** Opens the invite drawer, or explains the seat limit when no seat is free. */
const InviteMembersButton = ({
  isRestricted,
  hasReachedSeatLimit,
  isAppSumoUser,
  usedSeats,
  totalSeats,
}: InviteMembersButtonProps) => {
  const { t } = useTranslation('settings/team-members');
  const { t: tCommon } = useTranslation('common');
  const dispatch = useAppDispatch();
  const { trackAppSumoEvent } = useAppSumoTracking();
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);

  const handleOpenChange = (open: boolean) => {
    if (open && !hasReachedSeatLimit) return;
    setIsPopoverOpen(open);
    if (isAppSumoUser) {
      trackAppSumoEvent(
        open
          ? AppSumoUpsellEvents.UPGRADE_PROMPT_SHOWN
          : AppSumoUpsellEvents.UPGRADE_PROMPT_DISMISSED,
        { feature: 'seat_limit_team_members' }
      );
    }
  };

  const upgrade = () => {
    setIsPopoverOpen(false);
    if (isAppSumoUser) {
      trackAppSumoEvent(AppSumoUpsellEvents.UPGRADE_NOW_CLICKED, {
        feature: 'seat_limit_team_members',
      });
      trackAppSumoEvent(AppSumoUpsellEvents.SEAT_LIMIT_ADD_MORE_CLICKED, {
        feature: 'team_members',
      });
    }
    dispatch(toggleUpgradeModal('team_members_settings'));
  };

  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      open={isPopoverOpen}
      onOpenChange={handleOpenChange}
      title={
        <Flex align="center" justify="space-between" style={{ width: '100%' }}>
          <Typography.Text strong>
            {t('seatLimitPopoverTitle', { defaultValue: 'Seat Limit Reached' })}
          </Typography.Text>
          <Button
            type="text"
            size="small"
            aria-label={t('closePopover', { defaultValue: 'Close popover' })}
            onClick={event => {
              event.stopPropagation();
              setIsPopoverOpen(false);
            }}
          >
            ×
          </Button>
        </Flex>
      }
      content={
        <Flex vertical gap={12} style={{ maxWidth: 280 }}>
          <Typography.Text>
            {t('workspaceSeatLimitPopoverBody', {
              defaultValue:
                'Your workspace is using {{used}} of {{total}} available seats. Upgrade your plan to add more members.',
              used: usedSeats,
              total: totalSeats,
            })}
          </Typography.Text>
          <Button type="primary" onClick={upgrade}>
            {t('seatLimitPopoverCta', { defaultValue: 'Upgrade Now' })}
          </Button>
        </Flex>
      }
    >
      <Tooltip
        title={
          isRestricted
            ? tCommon('license-expired-subtitle', {
                defaultValue:
                  'Your Worklenz subscription has ended. Please renew to continue enjoying all features.',
              })
            : ''
        }
      >
        <Button
          type="primary"
          disabled={isRestricted}
          onClick={() => {
            if (!hasReachedSeatLimit) dispatch(toggleInviteMemberDrawer());
          }}
        >
          {t('addMoreSeats', { defaultValue: 'Add More Seats' })}
        </Button>
      </Tooltip>
    </Popover>
  );
};

export default InviteMembersButton;
