import React, { useEffect } from 'react';
import { Flex, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { verifyAuthentication } from '@/features/auth/authSlice';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { setSession } from '@/utils/session-helper';
import { setUser } from '@/features/user/userSlice';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_signup_completed } from '@/shared/worklenz-analytics-events';
import { claimJoinedSignup } from '@/utils/joinedSignup';
import logger from '@/utils/errorLogger';
import { WORKLENZ_REDIRECT_PROJ_KEY } from '@/shared/constants';
import { invitationRedirectService } from '@/services/invitation-redirect.service';
import { EMAIL_VERIFIED_PATH, postLoginRedirectService } from '@/services/post-login-redirect.service';
import { WorklenzLogoLoader } from '@/components/worklenz-loader/worklenz-loader';
import { getDefaultAuthenticatedPath } from '@/utils/guest-session';
import { ILocalSession } from '@/types/auth/local-session.types';

const REDIRECT_DELAY = 500; // Delay in milliseconds before redirecting

const AuthenticatingPage: React.FC = () => {
  const { t } = useTranslation('auth/auth-common');
  const navigate = useNavigate();
  const { state } = useLocation();
  const dispatch = useAppDispatch();
  const { trackMixpanelEvent } = useMixpanelTracking();

  const handleSuccessRedirect = (user: ILocalSession) => {
    // Check for pending invitation first (highest priority)
    const pendingInvitation = invitationRedirectService.getPendingInvitation();
    if (pendingInvitation) {
      console.log(
        '[Authenticating] Found pending invitation, redirecting to:',
        pendingInvitation.url
      );
      // Don't clear here - let the invite page clear it after successful join.
      // Full reload rehydrates auth/session state after login before the invite page runs.
      window.location.href = pendingInvitation.url;
      return;
    }

    // Return to a page that sent the user to log in (the MCP consent screen)
    const returnPath = postLoginRedirectService.consume();
    if (returnPath) {
      navigate(returnPath, { replace: true });
      return;
    }

    // Check for project redirect
    const project = localStorage.getItem(WORKLENZ_REDIRECT_PROJ_KEY);
    if (project) {
      localStorage.removeItem(WORKLENZ_REDIRECT_PROJ_KEY);
      // Full reload matches LoginPage and remounts project state for the post-login redirect.
      window.location.href = `/worklenz/projects/${project}?tab=tasks-list`;
      return;
    }

    navigate(getDefaultAuthenticatedPath(user));
  };

  useEffect(() => {
    // Only the latest run may act: one that was replaced must not use up the stored redirect.
    let isCancelled = false;
    let redirectTimer: ReturnType<typeof setTimeout> | undefined;

    const handleAuthentication = async () => {
      try {
        const session = await dispatch(verifyAuthentication()).unwrap();
        if (isCancelled) return;

        if (!session.authenticated) {
          return navigate('/auth/login');
        }

        // Set user session and state
        setSession(session.user);
        dispatch(setUser(session.user));

        if (claimJoinedSignup(session.user, { justJoined: state?.justJoined === true })) {
          trackMixpanelEvent(evt_signup_completed, { signup_path: 'joined' });
        }

        if (!session.user.setup_completed) {
          // Confirming the email comes first: setup offers to join a workspace only once it is done.
          return navigate(postLoginRedirectService.consumeIf(EMAIL_VERIFIED_PATH) ?? '/worklenz/setup');
        }

        // Redirect based on setup status
        redirectTimer = setTimeout(() => {
          handleSuccessRedirect(session.user);
        }, REDIRECT_DELAY);
      } catch (error) {
        if (isCancelled) return;
        logger.error('Authentication verification failed:', error);
        navigate('/auth/login');
      }
    };

    void handleAuthentication();
    return () => {
      isCancelled = true;
      clearTimeout(redirectTimer);
    };
  }, [dispatch, navigate]);

  return (
    <Flex vertical align="center" justify="center" gap="middle">
      <WorklenzLogoLoader />
      <Typography.Title level={3}>
        {t('authenticating', { defaultValue: 'Authenticating...' })}
      </Typography.Title>
      <Typography.Text>
        {t('gettingThingsReady', { defaultValue: 'Getting things ready for you...' })}
      </Typography.Text>
    </Flex>
  );
};

export default AuthenticatingPage;
