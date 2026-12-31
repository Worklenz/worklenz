import { useEffect, useState, useMemo, useCallback, memo, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Col, ConfigProvider, Flex, Menu, Tooltip } from '@/shared/antd-imports';
import { CrownOutlined } from '@ant-design/icons';
import { createPortal } from 'react-dom';

import InviteTeamMembers from '../../components/common/invite-team-members/InviteTeamMembers';
import { useAddonNavVisibility } from '@/addons/addon-slots';
import MobileMenuButton from './mobile-menu/MobileMenuButton';
import NavbarLogo from './NavbarLogo';
import NotificationButton from '../../components/navbar/notifications/notifications-drawer/notification/notification-button';
import ProfileButton from './user-profile/ProfileButton';
import SwitchTeamButton from './switch-team/SwitchTeamButton';
import UpgradePlanButton from './upgrade-plan/UpgradePlanButton';
import NotificationDrawer from '../../components/navbar/notifications/notifications-drawer/notification/notfication-drawer';
import AddClientDrawer from '@/components/client-portal/AddClientDrawer';
import UpgradePromptModal from '@/components/upgrade/UpgradePromptModal';
import { TrialDaysBadge } from './trial-badge/TrialDaysBadge';

import { useResponsive } from '@/hooks/useResponsive';
import { getJSONFromLocalStorage } from '@/utils/localStorageFunctions';
import { navRoutes, NavRoutesType, isRouteGatedForFreePlan } from './navRoutes';
import { useAuthService } from '@/hooks/useAuth';
import { authApiService } from '@/api/auth/auth.api.service';
import { ISUBSCRIPTION_TYPE } from '@/shared/constants';
import logger from '@/utils/errorLogger';
import TimerButton from './timers/TimerButton';
import QuickActionButton from './quick-actions/QuickActionButton';
import GlobalSearchButton from './global-search/GlobalSearchButton';
import WhatsNewTag from '@/components/whats-new/WhatsNewTag';
import WhatsNewModal from '@/components/whats-new/WhatsNewModal';
import WhatsNewReleaseViewerModal from '@/components/whats-new/WhatsNewReleaseViewerModal';
import { fetchCurrentRelease } from '@/features/whats-new/whatsNewSlice';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { selectCurrentProject } from '@/app/selectors';
import {
  toggleUpgradeModal,
  fetchOrganizationDetails,
  clearOrganization,
} from '@/features/admin-center/admin-center.slice';
import { fetchTeams } from '@/features/teams/teamSlice';
import { isTeamLeadRole, ROLE_DEFINITIONS, ROLE_NAMES } from '@/types/roles/role.types';
import { ConnectionStatusIndicator } from '@/components/connection-status/ConnectionStatusIndicator';
import { getSessionRoleName } from '@/utils/role-permissions.utils';
import { isSessionGuest } from '@/utils/guest-session';
import { useOrganizationPermissions } from '@/hooks/useOrganizationPermission';
import { usePortalStaffAccess } from '@/hooks/usePortalStaffAccess';

import { shouldShowNavbarUpgrade } from '@/utils/subscription-utils';

const Navbar = () => {
  const dispatch = useAppDispatch();
  const [current, setCurrent] = useState<string>('home');
  const [daysUntilExpiry, setDaysUntilExpiry] = useState<number | null>(null);

  const location = useLocation();
  const { isDesktop, isMobile, isTablet } = useResponsive();
  const { t } = useTranslation('navbar');
  const { t: tCommon } = useTranslation('common');

  // Get auth service and memoize derived values
  const authService = useAuthService();
  const currentSession = useMemo(() => authService.getCurrentSession(), [authService]);
  const isOwnerOrAdmin = useMemo(() => authService.isOwnerOrAdmin(), [authService]);
  const addonNavVisibility = useAddonNavVisibility();
  // A client's account owner opens the Client Portal too, for their own clients.
  const { isAccountOwner } = usePortalStaffAccess();
  const { permissions: organizationPermissions } = useOrganizationPermissions();
  const currentRole = useMemo(() => getSessionRoleName(currentSession), [currentSession]);
  const isFreePlan = currentSession?.subscription_type === ISUBSCRIPTION_TYPE.FREE;
  // Self-hosted deployments are licensed at the deployment level, so trial and
  // upgrade prompts never apply (even if the org row still carries a trial license).
  const isSelfHostedDeployment =
    currentSession?.deployment_mode === 'self_hosted' ||
    currentSession?.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED;
  const canInviteMembers = ROLE_DEFINITIONS[currentRole].canInviteMembers;

  const { setIdentity } = useMixpanelTracking();
  const [navRoutesList, setNavRoutesList] = useState<NavRoutesType[]>(navRoutes);
  const currentProject = useAppSelector(selectCurrentProject);
  const guestProjectStateRef = useRef<{ projectId: string | null; isGuest: boolean }>({
    projectId: null,
    isGuest: false,
  });

  useEffect(() => {
    authApiService
      .verify(true)
      .then(authorizeResponse => {
        if (authorizeResponse.authenticated) {
          authService.setCurrentSession(authorizeResponse.user);
          setIdentity(authorizeResponse.user);
        }
      })
      .catch(error => {
        logger.error('Error during authorization', error);
      });
  }, [authService, setIdentity]);

  // Teams list includes per-team logo_url — needed for the navbar logo for all roles
  useEffect(() => {
    if (currentSession) {
      dispatch(fetchTeams());
    }
  }, [currentSession?.team_id, dispatch]);

  // Refetch organization details when the active team changes (owner/admin).
  // Clear first so a previous team's logo cannot linger in Redux across soft switches.
  useEffect(() => {
    if (!currentSession?.team_id || !isOwnerOrAdmin) return;

    dispatch(clearOrganization());
    dispatch(fetchOrganizationDetails());
  }, [currentSession?.team_id, isOwnerOrAdmin, dispatch]);

  // Fetched once per app load (session bootstrap), not on every route change —
  // server-evaluated eligibility only needs to be re-checked on a fresh load
  // (see EC-7 / FR-6.8 in the What's New spec).
  useEffect(() => {
    dispatch(fetchCurrentRelease());
  }, [dispatch]);

  useEffect(() => {
    // Shared loader — used by all event sources below
    const loadNavRoutes = () => {
      // Load user customizations (names of routes user wants visible)
      const pinnedRouteNames: string[] = getJSONFromLocalStorage('navRoutesPinned') || [];

      // Start with all default routes
      let routes = [...navRoutes];

      // If user has customizations, show only pinned routes + custom routes
      // Otherwise show all defaults
      if (pinnedRouteNames.length > 0) {
        // Docs moved here from the Projects rail, so older saved lists don't name it.
        routes = routes.filter(
          route => route.name === 'docs' || pinnedRouteNames.includes(route.name)
        );
      }

      setNavRoutesList(routes);
    };

    // Initial load
    loadNavRoutes();

    // Same-tab updates: fires when PinRouteToNavbarButton calls
    // window.dispatchEvent(new Event('navRoutesUpdated'))
    window.addEventListener('navRoutesUpdated', loadNavRoutes);

    // Cross-tab / testing environment updates: the native 'storage' event fires
    // automatically when localStorage is written from a DIFFERENT tab or context.
    // It does NOT fire in the same tab that wrote — that's covered by the custom
    // event above — so together these two cover every possible scenario.
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'navRoutesPinned') loadNavRoutes();
    };
    window.addEventListener('storage', handleStorageChange);

    return () => {
      window.removeEventListener('navRoutesUpdated', loadNavRoutes);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  useEffect(() => {
    if (currentSession?.trial_expire_date) {
      const today = new Date();
      const expiryDate = new Date(currentSession.trial_expire_date);
      const diffTime = expiryDate.getTime() - today.getTime();
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
      setDaysUntilExpiry(diffDays);
    }
  }, [currentSession?.trial_expire_date]);

  // Guest status is team-level; project membership still controls visibility.
  const routeProjectId = location.pathname.match(/\/projects\/([^/]+)/)?.[1] || null;
  const projectId = currentProject?.projectId || currentProject?.project?.id || routeProjectId;
  // currentProject.projectId updates synchronously on navigation, but
  // currentProject.project (and its is_guest flag) only updates once the async
  // fetch resolves — until then project still holds the PREVIOUS project's data,
  // so it must not be trusted just because it's truthy.
  const projectDataMatchesId = Boolean(projectId) && currentProject?.project?.id === projectId;
  const projectIsGuest = projectDataMatchesId ? Boolean(currentProject?.project?.is_guest) : false;
  const guestStatusStorageKey = projectId ? `worklenz.guestProject.${projectId}` : null;
  const storedProjectIsGuest = guestStatusStorageKey
    ? sessionStorage.getItem(guestStatusStorageKey) === 'true'
    : false;

  if (projectId && guestProjectStateRef.current.projectId !== projectId) {
    guestProjectStateRef.current = {
      projectId,
      isGuest: projectDataMatchesId ? projectIsGuest : storedProjectIsGuest,
    };
  } else if (projectId && projectDataMatchesId) {
    guestProjectStateRef.current.isGuest = projectIsGuest;
  }

  useEffect(() => {
    if (!guestStatusStorageKey || !projectDataMatchesId) return;

    if (projectIsGuest) {
      sessionStorage.setItem(guestStatusStorageKey, 'true');
    } else {
      sessionStorage.removeItem(guestStatusStorageKey);
    }
  }, [projectDataMatchesId, guestStatusStorageKey, projectIsGuest]);

  // Prefer team-scoped session.is_guest so Home stays hidden after logout/login
  // even before a project is loaded. Project/sessionStorage remain as fallbacks
  // during invite accept / project fetch transitions.
  const isGuest = isSessionGuest(currentSession) || guestProjectStateRef.current.isGuest;
  const shouldHideGuestHome = isGuest;

  // Filtered NavRoutesType[] — shared by the desktop Menu (mapped below into
  // antd's {key, label} item shape) and MobileMenuButton, which needs the
  // original route objects (route.name, route.path, ...) rather than the
  // mapped-down menu items.
  const filteredRoutes = useMemo(() => {
    const isSelfHosted = currentSession?.subscription_type === ISUBSCRIPTION_TYPE.SELF_HOSTED;
    const isTeamLead = currentSession?.role_name ? isTeamLeadRole(currentSession.role_name) : false;

    return navRoutesList.filter(route => {
      // Add-on items can decide their own visibility (e.g. per-member access grants).
      const addonVisible = route.addonKey ? addonNavVisibility[route.addonKey] : undefined;
      if (addonVisible !== undefined) {
        if (!addonVisible) return false;
      } else if (
        route.adminOnly &&
        !isOwnerOrAdmin &&
        !(route.name === 'client-portal' && isAccountOwner)
      ) {
        return false;
      }
      if (route.requiredPermission && !organizationPermissions.includes(route.requiredPermission)) {
        return false;
      }
      if (route.selfHostedExcluded && isSelfHosted) return false;
      if (route.teamLeadOnly && !isTeamLead) return false;
      if (route.guestExcluded && shouldHideGuestHome) return false; // Hide Home for guest-only users
      return true;
    });
  }, [
    navRoutesList,
    isOwnerOrAdmin,
    isAccountOwner,
    organizationPermissions,
    currentSession,
    shouldHideGuestHome,
    addonNavVisibility,
  ]);

  const visibleRoutes = useMemo(() => {
    return filteredRoutes
      .map((route, index) => {
        // Free-plan users are blocked from paid features at the nav level.
        // Business-plan-only sections (Clients, Finance) are no longer
        // blocked here — they navigate normally and show an in-page blurred
        // preview with an upgrade prompt for non-business users instead.
        const shouldDisable = isRouteGatedForFreePlan(route, isFreePlan);

        const defaultLabel = t(route.name, { defaultValue: route.defaultLabel ?? route.name });

        return {
          key: route.path.split('/').pop() || route.name,
          disabled: false,
          label: shouldDisable ? (
            <Tooltip title={tCommon('upgrade-plan')} placement="bottom">
              <span style={{ cursor: 'pointer', fontWeight: 500 }}>
                {defaultLabel}
                <CrownOutlined style={{ fontSize: '14px', color: '#faad14', marginLeft: '4px' }} />
              </span>
            </Tooltip>
          ) : (
            <Link to={route.path} style={{ fontWeight: 500 }}>
              {defaultLabel}
            </Link>
          ),
        };
      });
  }, [filteredRoutes, t, tCommon, isFreePlan]);

  const currentRoute = useMemo(() => {
    const afterWorklenzString = location.pathname.split('/worklenz/')[1];
    const pathKey = afterWorklenzString?.split('/')[0];
    return pathKey ?? 'home';
  }, [location.pathname]);

  useEffect(() => {
    if (currentRoute !== current) {
      setCurrent(currentRoute);
    }
  }, [currentRoute, current]);

  const handleMenuClick = useCallback(
    (menuInfo: { key: string }) => {
      const { key } = menuInfo;

      const clickedRoute = navRoutesList.find(r => {
        const routeKey = r.path.split('/').pop() || r.name;
        return routeKey === key || r.name === key;
      });

      if (clickedRoute) {
        const shouldOpenModal = isRouteGatedForFreePlan(clickedRoute, isFreePlan);

        if (shouldOpenModal) {
          dispatch(toggleUpgradeModal('navbar'));
        }
      }
    },
    [isFreePlan, navRoutesList, dispatch]
  );

  return (
    <Col
      style={{
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        paddingInline: isDesktop ? 24 : 16,
        gap: 8,
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      <Flex
        style={{
          width: '100%',
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        {/* logo */}
        <NavbarLogo />

        <Flex
          align="center"
          justify={isDesktop ? 'space-between' : 'flex-end'}
          style={{ width: '100%' }}
        >
          {isDesktop && (
            <ConfigProvider
              theme={{
                components: {
                  Menu: {
                    fontSize: 13.5,
                    itemHeight: 32,
                    itemPaddingInline: 12,
                    itemMarginInline: 1,
                    itemBorderRadius: 6,
                  },
                },
              }}
            >
              <Menu
                selectedKeys={[current]}
                mode="horizontal"
                style={{ flex: 10, maxWidth: 720, minWidth: 0, border: 'none', lineHeight: '32px' }}
                items={visibleRoutes}
                onClick={handleMenuClick}
              />
            </ConfigProvider>
          )}

          <Flex gap={12} align="center">
            <ConfigProvider wave={{ disabled: true }}>
              {isDesktop && (
                <Flex>
                  <Flex gap={12} align="center">
                    {!isSelfHostedDeployment && <TrialDaysBadge />}
                    {!isSelfHostedDeployment &&
                      shouldShowNavbarUpgrade(currentSession) && <UpgradePlanButton showModal redirectToBilling={false} />}
                    <ConnectionStatusIndicator />
                    <Flex align="center" gap={6}>
                      <WhatsNewTag />
                      <QuickActionButton
                        canInviteMembers={canInviteMembers}
                        isInviteRestricted={Boolean(currentSession?.is_expired)}
                        isGuest={isGuest}
                      />
                      {!isGuest && <TimerButton />}
                      <NotificationButton />
                      <GlobalSearchButton />
                      <SwitchTeamButton />
                      {/* <HelpButton /> */}
                      <ProfileButton isOwnerOrAdmin={isOwnerOrAdmin} />
                    </Flex>
                  </Flex>
                </Flex>
              )}
              {isTablet && !isDesktop && (
                <Flex gap={12} align="center">
                  {!isSelfHostedDeployment && <TrialDaysBadge />}
                  <SwitchTeamButton />
                  <NotificationButton />
                  <ProfileButton isOwnerOrAdmin={isOwnerOrAdmin} />
                  <MobileMenuButton routes={filteredRoutes} isFreePlan={isFreePlan} showUpgrade={!isSelfHostedDeployment && shouldShowNavbarUpgrade(currentSession)} />
                </Flex>
              )}
              {isMobile && (
                <Flex gap={12} align="center">
                  {!isSelfHostedDeployment && <TrialDaysBadge />}
                  <NotificationButton />
                  <ProfileButton isOwnerOrAdmin={isOwnerOrAdmin} />
                  <MobileMenuButton routes={filteredRoutes} isFreePlan={isFreePlan} showUpgrade={!isSelfHostedDeployment && shouldShowNavbarUpgrade(currentSession)} />
                </Flex>
              )}
            </ConfigProvider>
          </Flex>
        </Flex>
      </Flex>

      {canInviteMembers && createPortal(<InviteTeamMembers />, document.body, 'invite-team-members')}
      {createPortal(<NotificationDrawer />, document.body, 'notification-drawer')}
      {createPortal(<AddClientDrawer />, document.body, 'add-client-drawer')}
      {createPortal(<UpgradePromptModal />, document.body, 'upgrade-prompt-modal')}
      {createPortal(<WhatsNewModal />, document.body, 'whats-new-modal')}
      {createPortal(<WhatsNewReleaseViewerModal />, document.body, 'whats-new-release-viewer-modal')}
    </Col>
  );
};

export default memo(Navbar);
