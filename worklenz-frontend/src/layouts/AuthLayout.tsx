import { useCallback } from 'react';
import { Outlet, useLocation } from 'react-router-dom';

import { Layout } from '@/shared/antd-imports';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useGoogleOneTap } from '@/hooks/useGoogleOneTap';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_login_with_google_one_tap_success } from '@/shared/worklenz-analytics-events';
import { LOGO_LIGHT, LOGO_DARK, XMAS_LOGO_LIGHT, XMAS_LOGO_DARK } from '@/shared/constants';

// These pages already show their own centered WorklenzLogoLoader while they
// redirect, so the layout's fixed top-left logo would double up with it.
const ROUTES_WITHOUT_FIXED_LOGO = ['/auth/authenticating', '/auth/logging-out'];

const AuthLayout = () => {
  const themeMode = useAppSelector(state => state.themeReducer.mode);
  const location = useLocation();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const handleGoogleOneTapSuccess = useCallback(() => {
    trackMixpanelEvent(evt_login_with_google_one_tap_success);
  }, [trackMixpanelEvent]);
  useGoogleOneTap(location.pathname === '/auth/login', handleGoogleOneTapSuccess);
  // AuthLayout stays mounted across /auth/* route changes, so this must be
  // recomputed per render rather than memoized once per mount — otherwise the
  // Christmas logo can go stale for a session that started before Dec 1.
  const isChristmasSeason = new Date().getMonth() === 11;

  const logoSrc =
    themeMode === 'dark'
      ? isChristmasSeason
        ? XMAS_LOGO_DARK
        : LOGO_DARK
      : isChristmasSeason
        ? XMAS_LOGO_LIGHT
        : LOGO_LIGHT;

  const showFixedLogo = !ROUTES_WITHOUT_FIXED_LOGO.includes(location.pathname);

  return (
    <Layout
      style={{
        minHeight: '100vh',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '56px 20px',
        position: 'relative',
      }}
    >
      {showFixedLogo && (
        <img
          src={logoSrc}
          alt="Worklenz"
          style={{
            position: 'fixed',
            top: 24,
            left: 28,
            height: 28,
            width: 'auto',
            zIndex: 2,
          }}
        />
      )}
      <div className={showFixedLogo ? 'wl-auth-card' : 'wl-auth-plain'}>
        <Outlet />
      </div>
    </Layout>
  );
};

export default AuthLayout;
