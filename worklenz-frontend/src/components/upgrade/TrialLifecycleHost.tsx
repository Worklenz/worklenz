import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAuthService } from '@/hooks/useAuth';
import { useSocket } from '@/socket/socketContext';
import {
  billingApiService,
  type IMemberOverageResponse,
} from '@/api/admin-center/billing.api.service';
import {
  beginLifecycleSelection,
  claimSessionInterruption,
  settleLifecycleSelection,
  hasClaimedSessionInterruption,
} from '@/config/appsumo-promo.config';
import type { ILocalSession } from '@/types/auth/local-session.types';
import {
  getPlanTrialDaysRemaining,
  hasBusinessFeatureAccess,
  isOnBusinessTrial,
} from '@/utils/subscription-utils';
import { TrialEndModal } from './TrialEndModal';
import { MemberOverageModal } from './MemberOverageModal';
import { MemberOverageBanner } from './MemberOverageBanner';
import { TrialCountdownBanner } from './TrialCountdownBanner';
import { Day13TrialModal } from './Day13TrialModal';

export type LifecycleInterruption = 'trial_end' | 'member_overage' | 'day_13' | 'appsumo' | null;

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
  if (session.last_expired_trial_id) return true;
  if (session.post_trial_plan_name && session.plan_trial_end_date) {
    return new Date(session.plan_trial_end_date).getTime() <= Date.now();
  }
  return false;
};

export const isDay13TrialDue = (session: ILocalSession | null): boolean => {
  if (!isOnBusinessTrial(session) || !session?.plan_trial_end_date) return false;
  const endMs = new Date(session.plan_trial_end_date).getTime();
  if (!Number.isFinite(endMs) || endMs <= Date.now()) return false;
  return getPlanTrialDaysRemaining(session) <= 1;
};

interface TrialLifecycleHostProps {
  shouldShowDay13?: boolean;
  shouldShowAppSumo?: boolean;
}

export const TrialLifecycleHost: React.FC<TrialLifecycleHostProps> = ({
  shouldShowDay13: shouldShowDay13Prop,
  shouldShowAppSumo = false,
}) => {
  const authService = useAuthService();
  const currentSession = authService.getCurrentSession();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();

  const [overage, setOverage] = useState<IMemberOverageResponse | null>(null);
  const [overageLoaded, setOverageLoaded] = useState(false);
  const [overageRevision, setOverageRevision] = useState(0);
  const initialFetchDoneRef = useRef(false);
  const overageTeamIdRef = useRef<string | null>(null);
  const { socket } = useSocket();
  const [trialEndDismissed, setTrialEndDismissed] = useState(false);
  const [overageDismissed, setOverageDismissed] = useState(false);
  const [day13Dismissed, setDay13Dismissed] = useState(false);
  const [manualOverageOpen, setManualOverageOpen] = useState(false);
  const [activeInterruption, setActiveInterruption] = useState<LifecycleInterruption>(null);

  const shouldShowTrialEnd = useMemo(
    () => isOwnerOrAdmin && isTrialEndedUnseen(currentSession),
    [currentSession, isOwnerOrAdmin]
  );

  const shouldShowDay13 = useMemo(
    () => shouldShowDay13Prop ?? (isOwnerOrAdmin && isDay13TrialDue(currentSession)),
    [currentSession, isOwnerOrAdmin, shouldShowDay13Prop]
  );

  useEffect(() => {
    if (!isOwnerOrAdmin || !currentSession?.team_id) {
      setOverageLoaded(true);
      return;
    }

    let cancelled = false;
    // Only the first answer decides which popup goes first. A later refresh may change nothing,
    // which would leave a new selection pending forever.
    const settleSelection = initialFetchDoneRef.current ? () => {} : beginLifecycleSelection();
    const teamId = currentSession.team_id;
    // A failed refresh keeps what is on screen, including an open selection, unless it
    // belongs to another workspace.
    const dropForeignOverage = () => {
      if (overageTeamIdRef.current !== teamId) setOverage(null);
    };
    billingApiService
      .getMemberOverage()
      .then(res => {
        if (cancelled) return;
        if (!res.done) return dropForeignOverage();
        overageTeamIdRef.current = teamId;
        setOverage(res.body?.isOverLimit ? res.body : null);
      })
      .catch(() => {
        if (!cancelled) dropForeignOverage();
      })
      .finally(() => {
        if (cancelled) return;
        initialFetchDoneRef.current = true;
        setOverageLoaded(true);
      });

    return () => {
      cancelled = true;
      settleSelection();
    };
  }, [currentSession?.team_id, isOwnerOrAdmin, overageRevision]);

  // Seat usage and limits change without a reload, e.g. when an invitee joins.
  useEffect(() => {
    if (!socket) return;
    const refresh = () => setOverageRevision(revision => revision + 1);
    socket.on('org:entitlements_updated', refresh);
    return () => {
      socket.off('org:entitlements_updated', refresh);
    };
  }, [socket]);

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
    settleLifecycleSelection();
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
  const showDay13Modal = activeInterruption === 'day_13' && !day13Dismissed;
  const showNonBlockingOverageBanner = Boolean(overage) && !showOverageModal;

  return (
    <>
      <TrialCountdownBanner />

      {showNonBlockingOverageBanner && overage && (
        <MemberOverageBanner overage={overage} onManageMembers={() => setManualOverageOpen(true)} />
      )}

      <TrialEndModal
        open={showTrialEndModal}
        planName={currentSession?.post_trial_plan_name || 'Free'}
        onClose={() => setTrialEndDismissed(true)}
      />

      <Day13TrialModal
        open={showDay13Modal}
        trialEndDate={currentSession?.plan_trial_end_date}
        onClose={() => setDay13Dismissed(true)}
      />

      {overage && (
        <MemberOverageModal
          // One draft per organization: a workspace switched in another tab must not inherit it.
          key={overage.members.find(member => member.is_owner)?.email}
          open={showOverageModal}
          overage={overage}
          onClose={() => {
            setOverageDismissed(true);
            setManualOverageOpen(false);
          }}
          onSaved={retainedEmails => {
            // A refresh may have replaced or cleared the overage while the save was in flight.
            setOverage(current => current && { ...current, retainedEmails });
            setOverageDismissed(true);
            setManualOverageOpen(false);
          }}
        />
      )}
    </>
  );
};
