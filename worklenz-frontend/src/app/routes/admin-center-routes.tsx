import { RouteObject } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { adminCenterItems } from '@/lib/admin-center-constants';
import { Navigate } from 'react-router-dom';
import { useAuthService } from '@/hooks/useAuth';
import { useAuditLogPermissions } from '@/hooks/useAuditLogPermissions';
import { InlineSuspenseFallback } from '@/components/suspense-fallback/suspense-fallback';
import AdminCenterLayout from '@/layouts/AdminCenterLayout';

const TimesheetSettingsPage = lazy(() => import('@/pages/admin-center/timesheets/TimesheetSettingsPage'));

const AdminCenterGuard = ({ children }: { children: React.ReactNode }) => {
  const isOwnerOrAdmin = useAuthService().isOwnerOrAdmin();

  if (!isOwnerOrAdmin) {
    return <Navigate to="/worklenz/unauthorized" replace />;
  }

  return <>{children}</>;
};

/**
 * Per-page guard for pages that must stay Owner/Admin-only even if the Admin Center as a
 * whole is ever opened to more roles (e.g. Security > Audit Log, Audit log spec).
 */
const OwnerOrAdminRouteGuard = ({ children }: { children: React.ReactNode }) => {
  const { canViewAuditLog } = useAuditLogPermissions();

  if (!canViewAuditLog) {
    return <Navigate to="/worklenz/unauthorized" replace />;
  }

  return <>{children}</>;
};

const adminCenterRoutes: RouteObject[] = [
  {
    path: 'admin-center',
    element: (
      <AdminCenterGuard>
        <AdminCenterLayout />
      </AdminCenterGuard>
    ),
    children: [
      {
        // Under Settings, reached from its card; not a sidebar entry of its own.
        path: 'settings/timesheets',
        element: (
          <Suspense fallback={<InlineSuspenseFallback />}>
            <TimesheetSettingsPage />
          </Suspense>
        ),
      },
      ...adminCenterItems.map(item => {
      const page = <Suspense fallback={<InlineSuspenseFallback />}>{item.element}</Suspense>;
      return {
        path: item.endpoint,
        element: item.ownerOrAdminOnly ? <OwnerOrAdminRouteGuard>{page}</OwnerOrAdminRouteGuard> : page,
      };
      }),
    ],
  },
];

export default adminCenterRoutes;
