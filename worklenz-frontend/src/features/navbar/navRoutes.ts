import { getAddonSlotItems } from '@/addons/addon-slots';
import {
  ORGANIZATION_PERMISSIONS,
  OrganizationPermission,
} from '@/types/admin-center/permission-schemes.types';

export type NavRoutesType = {
  name: string;
  path: string;
  adminOnly: boolean;
  requiredPermission?: OrganizationPermission;
  freePlanFeature?: boolean;
  selfHostedExcluded?: boolean;
  teamLeadOnly?: boolean;
  guestExcluded?: boolean; // Hide for guest-only users
  addonKey?: string; // Set for add-on routes so add-on visibility rules never touch core routes
  defaultLabel?: string; // Fallback label for routes without a navbar translation (add-ons)
};

// Shared by desktop (navbar.tsx) and mobile (MobileMenuButton.tsx) so both
// surfaces gate the exact same routes for free-plan users instead of each
// re-deriving the rule independently.
export const isRouteGatedForFreePlan = (route: NavRoutesType, isFreePlan: boolean): boolean =>
  !route.freePlanFeature && isFreePlan;

export const navRoutes: NavRoutesType[] = [
  {
    name: 'home',
    path: '/worklenz/home',
    adminOnly: false,
    freePlanFeature: true,
    guestExcluded: true, // Hide Home for guest-only users
  },
  {
    name: 'projects',
    path: '/worklenz/projects',
    adminOnly: false,
    freePlanFeature: true,
  },
  {
    name: 'docs',
    path: '/worklenz/docs',
    adminOnly: false,
    freePlanFeature: true, // The page shows its own plan gate
    guestExcluded: true, // Guests do not have docs access
  },
  {
    name: 'planner',
    path: '/worklenz/planner',
    adminOnly: true,
    freePlanFeature: false,
  },
  {
    name: 'client-portal',
    // Bare surface root — resolves to whichever item is pinned as default
    // (or 'clients' if nothing is pinned) via the client-portal index route.
    path: '/worklenz/client-portal',
    adminOnly: true,
    freePlanFeature: false,
    selfHostedExcluded: true,
  },
  {
    name: 'finance',
    path: '/worklenz/finance',
    adminOnly: true,
    freePlanFeature: false,
  },
  {
    name: 'reporting',
    // Reporting & Analytics — unlocked by "View reports" in the default permission scheme.
    // Classic reports remain at /worklenz/reporting/overview etc. under the same guard.
    path: '/worklenz/reporting/analytics',
    adminOnly: false,
    requiredPermission: ORGANIZATION_PERMISSIONS.VIEW_REPORTS,
    freePlanFeature: false,
  },
  {
    name: 'my-team-reports',
    path: '/worklenz/team-lead-reports',
    adminOnly: false,
    freePlanFeature: true,
    teamLeadOnly: true,
  },
  ...getAddonSlotItems('navigationItems').map(item => ({
    name: item.key,
    path: item.path || `/worklenz/${item.key}`,
    adminOnly: item.adminOnly ?? true,
    freePlanFeature: item.freePlanFeature ?? false,
    guestExcluded: item.guestExcluded ?? true,
    defaultLabel: item.defaultLabel,
    addonKey: item.key,
  })),
];
