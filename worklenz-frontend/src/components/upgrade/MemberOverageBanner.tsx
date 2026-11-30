import React from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Space, theme } from '@/shared/antd-imports';
import type { IMemberOverageResponse } from '@/api/admin-center/billing.api.service';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';

interface MemberOverageBannerProps {
  overage: IMemberOverageResponse;
  onManageMembers: () => void;
}

export const MemberOverageBanner: React.FC<MemberOverageBannerProps> = ({
  overage,
  onManageMembers,
}) => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        width: '100%',
        padding: `${token.paddingXS}px ${token.paddingMD}px`,
      }}
    >
      <Alert
        type="warning"
        showIcon
        banner
        style={{ borderRadius: token.borderRadius }}
        message={t('memberOverage.summary', {
          defaultValue: 'Your plan covers {{seats}} members, you have {{count}}.',
          seats: overage.seatLimit,
          count: overage.activeCount,
        })}
        action={
          <Space size="small">
            <Button size="small" onClick={onManageMembers}>
              {t('memberOverage.manageMembers', { defaultValue: 'Manage members' })}
            </Button>
            <Button
              size="small"
              type="primary"
              onClick={() => void openUpgradeForCurrentUser('member_overage')}
            >
              {t('memberOverage.upgradeToBusiness', { defaultValue: 'Upgrade to Business' })}
            </Button>
          </Space>
        }
      />
    </div>
  );
};
