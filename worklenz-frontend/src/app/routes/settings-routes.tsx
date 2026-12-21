import { RouteObject } from 'react-router-dom';
import { Navigate } from 'react-router-dom';
import { Suspense } from 'react';
import SettingsLayout from '@/layouts/SettingsLayout';
import { getAccessibleSettings, settingsItems } from '@/lib/settings/settings-constants';
import { useAuthService } from '@/hooks/useAuth';
import { isExpiredTrialSession } from '@/utils/subscription-utils';
import { InlineSuspenseFallback } from '@/components/suspense-fallback/suspense-fallback';

const SettingsGuard = ({
  children,
  item,
}: {
  children: React.ReactNode;
  item: (typeof settingsItems)[number];
}) => {
  const authService = useAuthService();
  const currentSession = authService.getCurrentSession();
  const isOwnerOrAdmin = authService.isOwnerOrAdmin();
  const accessibleSettings = getAccessibleSettings(isOwnerOrAdmin, currentSession);
  const hasAccess = accessibleSettings.includes(item);

  if (!hasAccess) {
    if (isExpiredTrialSession(currentSession)) {
      return <Navigate to="/worklenz/settings/profile" replace />;
    }
    return <Navigate to="/worklenz/unauthorized" replace />;
  }

  return <>{children}</>;
};

const settingsRoutes: RouteObject[] = [
  {
    path: 'settings',
    element: <SettingsLayout />,
    children: settingsItems.map(item => ({
      path: item.endpoint,
      element: (
        <Suspense fallback={<InlineSuspenseFallback />}>
          <SettingsGuard item={item}>{item.element}</SettingsGuard>
        </Suspense>
      ),
    })),
  },
];

export default settingsRoutes;
