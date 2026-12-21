import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import UpgradePlansLKR from '../upgrade-plans-lkr/upgrade-plans-lkr';
import { isLtdUpgradePathEnabled } from '@/utils/subscription-utils';
import { Button, Result, Spin } from '@/shared/antd-imports';
import { billingApiService, type IPerUserPlansResponse } from '@/api/admin-center/billing.api.service';
import UpgradePlans from '@/components/admin-center/billing/drawers/upgrade-plans/UpgradePlans';
import PerUserUpgradePlans from './PerUserUpgradePlans';
import logger from '@/utils/errorLogger';

/**
 * Chooses the upgrade modal content. Per-user plans on Paddle Billing replace the legacy plan cards
 * as soon as any of them is active; until then (or if they cannot be loaded) the legacy modal is
 * shown unchanged, so turning the new pricing on is a data change, not a deployment.
 */
interface UpgradePlansSwitchProps {
  /** Reports which pricing is shown, so the host modal can size itself to it. */
  regionalPlans?: boolean;
  expectsLtdOffer?: boolean;
  onModeChange?: (perUser: boolean) => void;
}

const UpgradePlansSwitch: React.FC<UpgradePlansSwitchProps> = ({ onModeChange, regionalPlans = false, expectsLtdOffer = false }) => {
  const { t } = useTranslation('per-user-pricing');
  const [attempt, setAttempt] = useState(0);
  const [perUser, setPerUser] = useState<IPerUserPlansResponse | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    billingApiService
      .getPerUserPlans()
      .then(response => {
        if (!cancelled) setPerUser(response.done && Array.isArray(response.body?.plans) ? response.body : null);
      })
      .catch(error => {
        logger.error('Failed to load per-user plans', error);
        if (!cancelled) setPerUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  useEffect(() => {
    if (perUser !== undefined) onModeChange?.(!!perUser?.plans.length && (!regionalPlans || perUser.has_ltd_codes));
  }, [perUser, onModeChange, regionalPlans]);

  if (perUser === undefined) {
    return (
      <div style={{ textAlign: 'center', padding: '40px' }}>
        <Spin />
      </div>
    );
  }

  // The current Paddle catalog sells additional LTD seats only. Until the billing
  // service supports a verified whole-team offer, never route LTD users to a
  // differently priced checkout. A failed catalog request cannot verify eligibility.
  if (isLtdUpgradePathEnabled() && (!perUser || perUser.has_ltd_codes || expectsLtdOffer)) {
    return (
      <Result
        status="info"
        title={t('offerUnavailable', { defaultValue: 'Your upgrade offer is currently unavailable.' })}
        extra={
          <Button onClick={() => { setPerUser(undefined); setAttempt(count => count + 1); }}>
            {t('retryOffer', { defaultValue: 'Try again' })}
          </Button>
        }
      />
    );
  }
  if (regionalPlans) return <UpgradePlansLKR />;

  return perUser?.plans.length ? <PerUserUpgradePlans data={perUser} /> : <UpgradePlans />;
};

export default UpgradePlansSwitch;
