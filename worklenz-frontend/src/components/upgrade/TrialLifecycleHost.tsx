import React, { useEffect, useMemo, useState } from 'react';
import { useAuthService } from '@/hooks/useAuth';
import {
  billingApiService,
  type IMemberOverageResponse,
} from '@/api/admin-center/billing.api.service';
import {
  claimSessionInterruption,
  hasClaimedSessionInterruption,
} from '@/config/appsumo-promo.config';
import type { ILocalSession } from '@/types/auth/local-session.types';
import { hasBusinessFeatureAccess } from '@/utils/subscription-utils';
import { TrialEndModal } from './TrialEndModal';
import { MemberOverageModal } from './MemberOverageModal';
import { MemberOverageBanner } from './MemberOverageBanner';

export type LifecycleInterruption =
  | 'trial_end'
  | 'member_overage'
  | 'day_13'
  | 'appsumo'
  | null;

export interface LifecycleResolutionInput {
  shouldShowTrialEnd: boolean;
  hasMemberOverage: boolean;
  shouldShowDay13: boolean;
  shouldShowAppSumo: boolean;
  sessionClaimed: boolean;
}

/**
 * Enforces the 1-interruption-per-session cap and strict precedence:
 * TrialEndModal > MemberOverageModal > Day13Modal > AppSumoPopup.
 */
export const resolveLifecycleInterruption = ({
  shouldShowTrialEnd,
  hasMemberOverage,
  shouldShowDay13,
  shouldShowAppSumo,
  sessionClaimed,
}: LifecycleResolutionInput): LifecycleInterruption => {
  if (sessionClaimed) return null;
  if (shouldShowTrialEnd) return 'trial_end';
  if (hasMemberOverage) return 'member_overage';
  if (shouldShowDay13) return 'day_13';
  if (shouldShowAppSumo) return 'appsumo';
  return null;
};

export const isTrialEndedUnseen = (session: ILocalSession | null): boolean => {
  if (!session || session.trial_end_screen_seen_at) return false;
  if (hasBusinessFeatureAccess(session)) return false;
  if (session.downgrade_grace_ends_at) return true;
  if (session.post_trial_plan_name && session.plan_trial_end_date) {
    return new Date(session.plan_trial_end_date).getTime() <= Date.now();
  }
  return false;
};

interface TrialLifecycleHostProps {
  shouldShowDay13?: boolean;
  shouldShowAppSumo?: boolean;
}

export const TrialLifecycleHost: React.FC<TrialLifecycleHostProps> = ({
  shouldShowDay13 = false,
  shouldShowAppSumo = false,
}) => {
  const authService = useAuthService();
  const currentSession = authService.getCurrentSession();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();

  const [overage, setOverage] = useState<IMemberOverageResponse | null>(null);
  const [overageLoaded, setOverageLoaded] = useState(false);
  const [trialEndDismissed, setTrialEndDismissed] = useState(false);
  const [overageDismissed, setOverageDismissed] = useState(false);
  const [manualOverageOpen, setManualOverageOpen] = useState(false);
  const [activeInterruption, setActiveInterruption] = useState<LifecycleInterruption>(null);

  const shouldShowTrialEnd = useMemo(
    () => isOwnerOrAdmin && isTrialEndedUnseen(currentSession),
    [currentSession, isOwnerOrAdmin]
  );

  useEffect(() => {
    if (!isOwnerOrAdmin || !currentSession?.team_id) {
      setOverageLoaded(true);
      return;
    }

    let cancelled = false;
    billingApiService
      .getMemberOverage()
      .then(res => {
        if (cancelled) return;
        if (res.done && res.body && (res.body.is_over_limit || res.body.count > res.body.seats)) {
          setOverage(res.body);
        } else {
          setOverage(null);
        }
      })
      .catch(() => {
        if (!cancelled) setOverage(null);
      })
      .finally(() => {
        if (!cancelled) setOverageLoaded(true);
      });

    return () => {
      cancelled = true;
    };
  }, [currentSession?.team_id, isOwnerOrAdmin]);

  useEffect(() => {
    if (!overageLoaded || activeInterruption !== null) return;

    const winner = resolveLifecycleInterruption({
      shouldShowTrialEnd,
      hasMemberOverage: Boolean(overage),
      shouldShowDay13,
      shouldShowAppSumo,
      sessionClaimed: hasClaimedSessionInterruption(),
    });

    if (winner === 'trial_end' || winner === 'member_overage' || winner === 'day_13') {
      claimSessionInterruption();
      setActiveInterruption(winner);
    }
  }, [
    activeInterruption,
    overage,
    overageLoaded,
    shouldShowAppSumo,
    shouldShowDay13,
    shouldShowTrialEnd,
  ]);

  const showTrialEndModal = activeInterruption === 'trial_end' && !trialEndDismissed;
  const showOverageModal =
    (activeInterruption === 'member_overage' && !overageDismissed) || manualOverageOpen;
  const showNonBlockingOverageBanner =
    activeInterruption === 'trial_end' && Boolean(overage) && !manualOverageOpen;

  return (
    <>
      {showNonBlockingOverageBanner && overage && (
        <MemberOverageBanner
          overage={overage}
          onManageMembers={() => setManualOverageOpen(true)}
        />
      )}

      <TrialEndModal
        open={showTrialEndModal}
        planName={currentSession?.post_trial_plan_name || 'Free'}
        onClose={() => setTrialEndDismissed(true)}
      />

      {overage && (
        <MemberOverageModal
          open={showOverageModal}
          overage={overage}
          onClose={() => {
            setOverageDismissed(true);
            setManualOverageOpen(false);
          }}
          onSaved={() => {
            setOverage(null);
            setOverageDismissed(true);
            setManualOverageOpen(false);
          }}
        />
      )}
    </>
  );
};
