import { FileTextOutlined } from '@/shared/icons';
import {
  AppstoreOutlined,
  BarChartOutlined,
  ClockCircleOutlined,
  CrownOutlined,
  DollarOutlined,
  GroupOutlined,
  HomeOutlined,
  MenuOutlined,
  ProjectOutlined,
  ReadOutlined,
} from '@/shared/antd-imports';
import { Dropdown, Flex } from '@/shared/antd-imports';
import React, { memo, ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { toggleUpgradeModal } from '@/features/admin-center/admin-center.slice';
import UpgradePlanButton from '../upgrade-plan/UpgradePlanButton';
import InviteButton from '../invite/InviteButton';
import SwitchTeamButton from '../switch-team/SwitchTeamButton';
import { isRouteGatedForFreePlan, NavRoutesType } from '../navRoutes';
import '../navbar-icon-hover.css';

// Keyed by NavRoutesType['name'] — mirrors every entry in navRoutes.ts so the
// mobile menu always has an icon for whatever the desktop nav currently shows.
const ROUTE_ICONS: Record<string, ReactNode> = {
  home: React.createElement(HomeOutlined),
  projects: React.createElement(ProjectOutlined),
  docs: React.createElement(FileTextOutlined),
  planner: React.createElement(ClockCircleOutlined),
  'client-portal': React.createElement(GroupOutlined),
  finance: React.createElement(DollarOutlined),
  reporting: React.createElement(ReadOutlined),
  'my-team-reports': React.createElement(BarChartOutlined),
};
const DEFAULT_ROUTE_ICON = React.createElement(AppstoreOutlined);

interface MobileMenuButtonProps {
  routes: NavRoutesType[];
  isFreePlan: boolean;
  showUpgrade?: boolean;
}

const MobileMenuButton = ({ routes, isFreePlan, showUpgrade }: MobileMenuButtonProps) => {
  // localization
  const { t } = useTranslation('navbar');
  const dispatch = useAppDispatch();

  const [isOpen, setIsOpen] = useState(false);
  const close = () => setIsOpen(false);

  const mobileMenu = (
    <div className="wl-menu-panel" style={{ width: 260 }}>
      <nav>
        {routes.map(route => {
          const gated = isRouteGatedForFreePlan(route, isFreePlan);
          const content = (
            <>
              {ROUTE_ICONS[route.name] ?? DEFAULT_ROUTE_ICON}
              {t(route.name, { defaultValue: route.defaultLabel ?? route.name })}
              {gated && <CrownOutlined style={{ marginInlineStart: 'auto', color: '#e09a17' }} />}
            </>
          );

          // Free-plan users tapping a gated route open the same upgrade
          // modal desktop's handleMenuClick opens, and never navigate
          // straight to a paid route.
          return gated ? (
            <button
              key={route.path}
              type="button"
              className="wl-menu-item"
              onClick={() => {
                close();
                dispatch(toggleUpgradeModal('mobile_menu_button'));
              }}
            >
              {content}
            </button>
          ) : (
            <NavLink key={route.path} to={route.path} className="wl-menu-item" onClick={close}>
              {content}
            </NavLink>
          );
        })}
      </nav>
      <div className="wl-menu-divider" />
      <Flex vertical gap={8} style={{ padding: 4 }}>
        <SwitchTeamButton />
        {showUpgrade && <UpgradePlanButton showModal redirectToBilling={false} />}
        <InviteButton />
      </Flex>
    </div>
  );

  return (
    <Dropdown
      popupRender={() => mobileMenu}
      placement="bottomRight"
      trigger={['click']}
      open={isOpen}
      onOpenChange={setIsOpen}
    >
      <button
        type="button"
        className="navbar-icon-hover"
        aria-label={t('menu', { defaultValue: 'Menu' })}
        aria-expanded={isOpen}
      >
        <MenuOutlined style={{ fontSize: 18 }} />
      </button>
    </Dropdown>
  );
};

export default memo(MobileMenuButton);
