import { Layout } from '@/shared/antd-imports';
import { Outlet, useLocation, useMatches } from 'react-router-dom';
import { memo, useMemo } from 'react';

import GlobalUpgradeModal from '@/components/upgrade/GlobalUpgradeModal';
import { EmailVerificationBanner } from '@/components/auth/EmailVerificationBanner';
import { ReadOnlyAccessBanner } from '@/components/upgrade/ReadOnlyAccessBanner';
import { TrialLifecycleHost } from '@/components/upgrade/TrialLifecycleHost';
import { PROJECTS_RAIL_SUB_ROUTES, FINANCE_RAIL_SUB_ROUTES } from '@/features/navigation/nav-registry';
import { useHomeDashboardSocketSync } from '@/hooks/useHomeDashboardSocketSync';
import { useScheduleSocketHandlers } from '@/hooks/useScheduleSocketHandlers';

const MainLayout = memo(() => {
  const location = useLocation();
  const matches = useMatches();

  // Routes (including add-on routes) can opt out of the centered, width-capped
  // content container with `handle: { fullWidth: true }`.
  const isFullWidthRoute = matches.some(
    match => (match.handle as { fullWidth?: boolean } | undefined)?.fullWidth === true
  );

  // Mounted here (rather than HomeLayout) so Home's RTK Query cache is kept
  // fresh even when the triggering event fires while the user is elsewhere
  // in the app, e.g. changing a task's status from a Project view — HomeLayout
  // unmounts and stops listening the moment you navigate away from Home.
  useHomeDashboardSocketSync();

  // Mounted here (rather than PlannerLayout) so Planner/Schedule's RTK Query cache
  // is kept fresh when tasks are created, assigned, or modified from any project view
  // or task drawer — PlannerLayout unmounts when navigating away to Projects.
  useScheduleSocketHandlers();

  const isProjectView = useMemo(
    () =>
      (location.pathname.includes('/projects/') && !location.pathname.endsWith('/projects')) ||
      location.pathname.includes('/worklenz/planner') ||
      location.pathname.includes('/worklenz/schedule') ||
      isFullWidthRoute,
    [location.pathname, isFullWidthRoute]
  );

  const isProjectListView = useMemo(
    () => location.pathname.includes('/projects') && location.search.includes('page='),
    [location.pathname, location.search]
  );

  const isHomePage = useMemo(
    () =>
      location.pathname === '/worklenz/home' ||
      location.pathname.endsWith('/home') ||
      location.pathname.startsWith('/worklenz/home/'),
    [location.pathname]
  );

  const isSettingsPage = location.pathname.startsWith('/worklenz/settings');

  const isPlannerPage = useMemo(
    () => location.pathname.includes('/worklenz/planner'),
    [location.pathname]
  );

  // Any route nested under /worklenz/projects/ that the rail itself owns
  // (Time Entries, Recurring Tasks, etc.) — checked against the registry
  // rather than hardcoded paths, so this can't silently stop matching the
  // way a manual path list already did once a route moved under Projects.
  // Excludes /worklenz/projects/:projectId, whose segment won't be a known
  // rail item key.
  const isProjectsSubRoute = useMemo(() => {
    const prefix = '/worklenz/projects/';
    if (!location.pathname.startsWith(prefix)) return false;
    const segment = location.pathname.slice(prefix.length).split('/')[0];
    return PROJECTS_RAIL_SUB_ROUTES.has(segment);
  }, [location.pathname]);

  // Same idea as isProjectsSubRoute above, for Finance's own SimpleRailLayout
  // sub-routes (Profitability, Budgets, Invoices, ...).
  const isFinanceSubRoute = useMemo(() => {
    const prefix = '/worklenz/finance/';
    if (!location.pathname.startsWith(prefix)) return false;
    const segment = location.pathname.slice(prefix.length).split('/')[0];
    return FINANCE_RAIL_SUB_ROUTES.has(segment);
  }, [location.pathname]);

  // Pages that mount their own SimpleRailLayout left rail (see main-routes.tsx)
  // need the full width for themselves — they handle their own content
  // padding internally, so MainLayout must not double up on it here.
  const hasSideRail = useMemo(
    () =>
      isHomePage ||
      isPlannerPage ||
      isSettingsPage ||
      location.pathname.startsWith('/worklenz/admin-center') ||
      location.pathname === '/worklenz/projects' ||
      (location.pathname.endsWith('/projects') && !location.pathname.includes('/admin-center/')) ||
      isProjectsSubRoute ||
      location.pathname === '/worklenz/docs' ||
      location.pathname.includes('/worklenz/team-lead-reports') ||
      location.pathname === '/worklenz/finance' ||
      location.pathname.endsWith('/finance') ||
      isFinanceSubRoute,
    [location.pathname, isHomePage, isPlannerPage, isSettingsPage, isProjectsSubRoute, isFinanceSubRoute]
  );

  const contentClassName = [
    hasSideRail ? 'w-full' : 'px-4 sm:px-8 lg:px-12 xl:px-16 mx-auto w-full',
    !isProjectView && !isHomePage && !hasSideRail
      ? 'overflow-x-clip max-w-[1400px]'
      : '',
    isProjectListView && !hasSideRail ? 'overflow-x-clip max-w-[1600px]' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <ReadOnlyAccessBanner />
      <EmailVerificationBanner />
      <TrialLifecycleHost />
      <Layout.Content className={contentClassName}>
        <Outlet />
      </Layout.Content>

      <GlobalUpgradeModal />
    </>
  );
});

MainLayout.displayName = 'MainLayout';

export default MainLayout;
