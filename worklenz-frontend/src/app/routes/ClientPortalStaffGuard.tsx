import { memo } from 'react';
import { Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Result } from '@/shared/antd-imports';
import { SuspenseFallback } from '@/components/suspense-fallback/suspense-fallback';
import { PortalAdminContext } from '@/components/client-portal/v2/portal-staff-access';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import { usePortalStaffAccess } from '@/hooks/usePortalStaffAccess';
import { PORTAL_ROOT, portalPaths } from '@/pages/client-portal/portal-paths';

/** Pages an account owner cannot use: their API stays Owner/Admin only. */
const ADMIN_ONLY_PATHS = [
  portalPaths.overview,
  portalPaths.settings,
  portalPaths.invoices,
  `${PORTAL_ROOT}/quotes`,
  `${portalPaths.clients}/manage`,
];

export const isAdminOnlyPortalPath = (pathname: string): boolean =>
  ADMIN_ONLY_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));

/** Owners and Admins open every Client Portal page; a client's account owner opens the shared ones. */
export const ClientPortalStaffGuard = memo(({ children }: { children: React.ReactNode }) => {
  const { t } = useTranslation('client-portal-v2-hub');
  const { isAuthenticated, location } = useAuthStatus();
  const { isAdmin, isAccountOwner, isLoading, isError, retry } = usePortalStaffAccess();

  if (!isAuthenticated) {
    return <Navigate to="/auth" state={{ from: location }} replace />;
  }
  if (isAdmin) {
    return <PortalAdminContext.Provider value={true}>{children}</PortalAdminContext.Provider>;
  }
  if (isLoading) return <SuspenseFallback />;
  if (isError) {
    return (
      <Result
        status="error"
        title={t('errors.loadDescription', { defaultValue: 'Please try again.' })}
        extra={
          <Button type="primary" onClick={retry}>
            {t('retry', { defaultValue: 'Retry' })}
          </Button>
        }
      />
    );
  }
  if (!isAccountOwner) return <Navigate to="/worklenz/unauthorized" />;
  if (isAdminOnlyPortalPath(location.pathname)) {
    return <Navigate to={portalPaths.clients} replace />;
  }
  return <PortalAdminContext.Provider value={false}>{children}</PortalAdminContext.Provider>;
});

ClientPortalStaffGuard.displayName = 'ClientPortalStaffGuard';
