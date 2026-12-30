import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Button, Layout, Result, Spin } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { clearAuth, initializeAuth } from '@/store/slices/authSlice';
import { saveReturnTo } from '@/utils/returnTo';

interface ProtectedRouteProps {
  children: React.ReactNode;
}

const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ children }) => {
  const { isAuthenticated, isLoading, token, sessionCheckFailed } = useAppSelector((state) => state.auth);
  const dispatch = useAppDispatch();
  const { t } = useTranslation();
  const location = useLocation();

  // If we're still loading, show a loading spinner
  if (isLoading) {
    return (
      <Layout style={{ 
        minHeight: '100vh', 
        display: 'flex', 
        alignItems: 'center', 
        justifyContent: 'center' 
      }}>
        <Spin size="large" />
      </Layout>
    );
  }

  // The stored sign-in could not be checked: offer a retry instead of signing them out.
  if (!isAuthenticated && token && sessionCheckFailed) {
    return (
      <Layout style={{ minHeight: '100vh', justifyContent: 'center' }}>
        <Result
          status="warning"
          title={t('signIn.checkFailedTitle', { defaultValue: "We couldn't load your portal" })}
          subTitle={t('signIn.checkFailedDescription', {
            defaultValue: 'This looks like a connection or server problem. Please try again.',
          })}
          extra={[
            <Button key="retry" type="primary" onClick={() => dispatch(initializeAuth())}>
              {t('common.retry', { defaultValue: 'Retry' })}
            </Button>,
            <Button key="sign-in" onClick={() => dispatch(clearAuth())}>
              {t('signIn.signInAgain', { defaultValue: 'Sign in again' })}
            </Button>,
          ]}
        />
      </Layout>
    );
  }

  // If not authenticated, redirect to login
  if (!isAuthenticated || !token) {
    // Remember where they were going so sign-in (including the emailed-link step) lands there.
    saveReturnTo(`${location.pathname}${location.search}`);
    return (
      <Navigate 
        to="/auth/login" 
        state={{ from: location }} 
        replace 
      />
    );
  }

  // If authenticated, render the protected content
  return <>{children}</>;
};

export default ProtectedRoute;