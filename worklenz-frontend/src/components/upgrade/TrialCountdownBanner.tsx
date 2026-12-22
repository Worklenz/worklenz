import React, { useCallback, useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from 'react-i18next';
import { Alert, Button, theme } from '@/shared/antd-imports';
import { useAuthService } from '@/hooks/useAuth';
import { useUpgradeForCurrentUser } from '@/hooks/useUpgradeForCurrentUser';
import {
  getPlanTrialDaysRemaining,
  isOnBusinessTrial,
} from '@/utils/subscription-utils';

const DAY10_DISMISS_TTL_MS = 24 * 60 * 60 * 1000;
const DAY10_DISMISS_KEY_PREFIX = 'worklenz_trial_day10_banner_dismissed_at';

const getDay10DismissKey = (teamId?: string | null): string =>
  teamId ? `${DAY10_DISMISS_KEY_PREFIX}_${teamId}` : DAY10_DISMISS_KEY_PREFIX;

const isDay10BannerDismissed = (teamId?: string | null): boolean => {
  try {
    const raw = localStorage.getItem(getDay10DismissKey(teamId));
    if (!raw) return false;
    const timestamp = Number(raw);
    if (!Number.isFinite(timestamp)) return false;
    return Date.now() - timestamp < DAY10_DISMISS_TTL_MS;
  } catch {
    return false;
  }
};

const markDay10BannerDismissed = (teamId?: string | null): void => {
  try {
    localStorage.setItem(getDay10DismissKey(teamId), String(Date.now()));
  } catch {
    // Ignore localStorage errors
  }
};

export const TrialCountdownBanner: React.FC = () => {
  const { t } = useTranslation('common');
  const { token } = theme.useToken();
  const authService = useAuthService();
  const { openUpgradeForCurrentUser } = useUpgradeForCurrentUser();

  const currentSession = authService.getCurrentSession();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();
  const teamId = currentSession?.team_id;

  const [dismissed, setDismissed] = useState(() => isDay10BannerDismissed(teamId));

  useEffect(() => {
    setDismissed(isDay10BannerDismissed(teamId));
  }, [teamId]);

  const handleDismissDay10 = useCallback(() => {
    markDay10BannerDismissed(teamId);
    setDismissed(true);
  }, [teamId]);

  if (!isOnBusinessTrial(currentSession) || !currentSession?.plan_trial_end_date) {
    return null;
  }

  const endMs = new Date(currentSession.plan_trial_end_date).getTime();
  if (!Number.isFinite(endMs) || endMs <= Date.now()) {
    return null;
  }

  const daysLeft = getPlanTrialDaysRemaining(currentSession);
  if (daysLeft > 4) {
    return null;
  }

  const isDay13 = daysLeft <= 1;

  if (!isOwnerOrAdmin) {
    if (!isDay13) {
      return null;
    }

    const formattedDate = dayjs(currentSession.plan_trial_end_date).format('MMM D, YYYY');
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
          type="info"
          showIcon
          banner
          closable={false}
          style={{ borderRadius: token.borderRadius }}
          message={t('trialCountdown.day13MemberNotice', {
            date: formattedDate,
            defaultValue: "Your admin's trial ends {{date}}",
          })}
        />
      </div>
    );
  }

  if (isDay13) {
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
          closable={false}
          style={{ borderRadius: token.borderRadius }}
          message={t('trialCountdown.day13AdminTitle', {
            defaultValue: 'Your Business trial ends tomorrow.',
          })}
          action={
            <Button
              size="small"
              type="primary"
              onClick={() => void openUpgradeForCurrentUser('trial_day13_banner')}
            >
              {t('trialCountdown.keepBusiness', { defaultValue: 'Keep Business' })}
            </Button>
          }
        />
      </div>
    );
  }

  if (dismissed) {
    return null;
  }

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
        type="info"
        showIcon
        banner
        closable
        onClose={handleDismissDay10}
        style={{ borderRadius: token.borderRadius }}
        message={t('trialCountdown.day10AdminTitle', {
          days: daysLeft,
          defaultValue: '{{days}} days left on Business. Keep your features when the trial ends.',
        })}
        action={
          <Button
            size="small"
            type="primary"
            onClick={() => void openUpgradeForCurrentUser('trial_day10_banner')}
          >
            {t('trialCountdown.keepBusiness', { defaultValue: 'Keep Business' })}
          </Button>
        }
      />
    </div>
  );
};
