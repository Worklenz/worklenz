import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Spin } from '@/shared/antd-imports';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useAuthService } from '@/hooks/useAuth';
import { useRegionCheck } from '@/hooks/useRegionCheck';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import { isLtdUpgradePathEnabled, isAppSumoUser as checkIsAppSumoUser } from '@/utils/subscription-utils';
import UpgradePlansSwitch from '@/components/admin-center/billing/drawers/upgrade-plans-per-user/UpgradePlansSwitch';
import UpgradePlansLKR from '@/components/admin-center/billing/drawers/upgrade-plans-lkr/upgrade-plans-lkr';

// The single "Upgrade Now" pricing modal, driven by isUpgradeModalOpen and
// mounted once per top-level layout (MainLayout, ReportingLayout,
// ClientPortalLayout — see each for why every one of them needs its own
// copy rather than sharing a single mount point). Kept as one component so
// the three copies can't drift apart the way MainLayout's and
// ReportingLayout's previously did (LKR region check + zIndex 1050 vs. a
// plain UpgradePlans + zIndex 1000).
const GlobalUpgradeModal: React.FC = () => {
  const dispatch = useAppDispatch();
  const { isUpgradeModalOpen, upgradeModalSource, upgradeModalVariant, billingInfo } = useAppSelector(state => state.adminCenterReducer);
  const currentSession = useAuthService().getCurrentSession();
  const { isLkrUser, regionCheckComplete } = useRegionCheck();

  const isAppSumoUser = useMemo(
    () => checkIsAppSumoUser(currentSession, billingInfo),
    [billingInfo, currentSession]
  );

  const { trackMixpanelEvent } = useMixpanelTracking();
  const tracked = useRef(false);
  useEffect(() => {
    if (isUpgradeModalOpen && !tracked.current && isLtdUpgradePathEnabled()) {
      trackMixpanelEvent('upgrade_modal_viewed', {
        source: upgradeModalSource,
        plan_type: currentSession?.subscription_type,
        variant: upgradeModalVariant,
      });
    }
    tracked.current = isUpgradeModalOpen;
  }, [currentSession?.subscription_type, isUpgradeModalOpen, trackMixpanelEvent, upgradeModalSource, upgradeModalVariant]);

  // The per-user cards are only two or three columns wide, so they get a narrower modal than the
  // legacy four-card layout.
  const [perUserPricing, setPerUserPricing] = useState(false);

  const modalWidth = isAppSumoUser && isLtdUpgradePathEnabled() ? 700 : isLkrUser ? 'fit-content' : isAppSumoUser ? 700 : perUserPricing ? 1000 : 1400;

  return (
    <Modal
      open={isUpgradeModalOpen}
      onCancel={() => dispatch(toggleUpgradeModal())}
      width={modalWidth}
      centered
      okButtonProps={{ hidden: true }}
      cancelButtonProps={{ hidden: true }}
      // Must outrank whatever gated form/modal was open when the user hit
      // "Upgrade Now" (e.g. Add Expense) — antd Modals default to the same
      // z-index (1000), so without this the one mounted first would paint
      // underneath a modal that opened later, like the quick-action forms
      // it's meant to interrupt.
      zIndex={1050}
      destroyOnHidden
      maskClosable={false}
    >
      <div style={{ padding: '20px' }}>
        {regionCheckComplete ? (
          isLkrUser && !isLtdUpgradePathEnabled() ? <UpgradePlansLKR /> : (
            <UpgradePlansSwitch
              onModeChange={setPerUserPricing}
              regionalPlans={isLkrUser}
              expectsLtdOffer={isLtdUpgradePathEnabled() && isAppSumoUser}
            />
          )
        ) : (
          <div style={{ textAlign: 'center', padding: '40px' }}><Spin /></div>
        )}
      </div>
    </Modal>
  );
};

export default GlobalUpgradeModal;
