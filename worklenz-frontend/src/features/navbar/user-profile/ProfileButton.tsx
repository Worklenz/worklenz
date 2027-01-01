import { isSelfHostedSession } from '@/utils/subscription-utils';
import {
  DashboardOutlined,
  LogoutOutlined,
  SettingOutlined,
  CreditCardOutlined,
} from '@/shared/antd-imports';
import {
  Dropdown,
  Flex,
  Tooltip,
  Typography,
  MoonOutlined,
  SunOutlined,
} from '@/shared/antd-imports';
import { MobileOutlined } from '@/shared/icons';

import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { memo, useState } from 'react';
import MobileAppModal from '@/components/mobile-app/MobileAppModal';

import { useAppSelector } from '@/hooks/useAppSelector';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { toggleThemeWithTransition } from '@/features/theme/themeSlice';
import { RootState } from '@/app/store';
import { selectCurrentProject } from '@/app/selectors';

import { getRole } from '@/utils/session-helper';
import { RoleName } from '@/types/roles/role.types';
import { useAuthService } from '@/hooks/useAuth';
import { isSessionGuest } from '@/utils/guest-session';

import './profile-button.css';
import SingleAvatar from '@/components/common/single-avatar/single-avatar';
import { useAuthStatus } from '@/hooks/useAuthStatus';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { useTooltipTheme } from '@/hooks/useTooltipTheme';

interface ProfileButtonProps {
  isOwnerOrAdmin: boolean;
}

const ProfileButton = ({ isOwnerOrAdmin }: ProfileButtonProps) => {
  const { t } = useTranslation('navbar');
  const { tooltipProps } = useTooltipTheme();
  const currentSession = useAppSelector((state: RootState) => state.userReducer);
  const currentProject = useAppSelector(selectCurrentProject);
  const authService = useAuthService();
  const authSession = authService.getCurrentSession();
  const { isLicenseExpired } = useAuthStatus();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const dispatch = useAppDispatch();

  const role = getRole();

  // Record<RoleName, string> ensures this stays in sync with the role set;
  // TypeScript errors if a role is added without a matching translation key here.
  const ROLE_TRANSLATION_KEY: Record<RoleName, string> = {
    Owner: 'ownerRole',
    Admin: 'adminRole',
    'Team Lead': 'teamLeadRole',
    Member: 'memberRole',
  };
  const roleTranslationKey = role === 'Unknown' ? undefined : ROLE_TRANSLATION_KEY[role];
  // Prefer localStorage session (full auth payload) over userReducer, which
  // historically omitted is_guest and caused guests to display as Member.
  const profileRole =
    isSessionGuest(authSession) ||
      isSessionGuest(currentSession) ||
      Boolean(currentProject?.project?.is_guest)
      ? t('guestRole', { defaultValue: 'Guest' })
      : roleTranslationKey
        ? t(roleTranslationKey, { defaultValue: roleTranslationKey })
        : role;
  const themeMode = useAppSelector((state: RootState) => state.themeReducer.mode);
  const isDark = themeMode === 'dark';
  const [mobileModalOpen, setMobileModalOpen] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const profileMenu = (
    <div className="wl-menu-panel" style={{ width: 248 }}>
      <Flex gap={10} align="center" style={{ padding: '8px 8px 10px' }}>
        <SingleAvatar
          avatarUrl={currentSession?.avatar_url}
          name={currentSession?.name}
          email={currentSession?.email}
          size={36}
          marginRight={0}
        />
        <Flex vertical style={{ flex: 1, minWidth: 0 }}>
          <Flex align="center" gap={6} style={{ minWidth: 0 }}>
            <Typography.Text
              ellipsis={{ tooltip: currentSession?.name }} // Show tooltip on hover
              style={{ fontWeight: 600 }}
            >
              {currentSession?.name}
            </Typography.Text>
            <span className="profile-role">{profileRole}</span>
          </Flex>
          <Typography.Text
            type="secondary"
            ellipsis={{ tooltip: currentSession?.email }} // Show tooltip on hover
            style={{ fontSize: 12 }}
          >
            {currentSession?.email}
          </Typography.Text>
        </Flex>
      </Flex>
      <div className="wl-menu-divider" />

      {/* Any choice closes the menu. */}
      <div onClick={() => setDropdownOpen(false)}>
        {isOwnerOrAdmin && (
          <Link to="/worklenz/admin-center/overview" className="wl-menu-item">
            <DashboardOutlined />
            {t('adminCenter', { defaultValue: 'Admin Center' })}
          </Link>
        )}
        {isOwnerOrAdmin && (
          <Link
            to="/worklenz/admin-center/billing"
            className="wl-menu-item"
            onClick={() => {
              trackMixpanelEvent('billing_profile_dropdown_click', {
                user_type: currentSession?.subscription_type?.toLowerCase(),
                is_owner_or_admin: true,
              });
            }}
          >
            <CreditCardOutlined />
            {t('billing', { defaultValue: 'Billing' })}
          </Link>
        )}
        <Link to="/worklenz/settings/profile" className="wl-menu-item">
          <SettingOutlined />
          {t('settings', { defaultValue: 'Settings' })}
        </Link>
        {!isLicenseExpired && !isSelfHostedSession(authSession) && (
          <button type="button" className="wl-menu-item" onClick={() => setMobileModalOpen(true)}>
            <MobileOutlined />
            {t('getMobileApp', { defaultValue: 'Get Mobile App' })}
          </button>
        )}
        <button
          type="button"
          className="wl-menu-item"
          onClick={() => toggleThemeWithTransition(dispatch)}
        >
          {isDark ? <SunOutlined /> : <MoonOutlined />}
          {isDark
            ? t('lightMode', { defaultValue: 'Light Mode' })
            : t('darkMode', { defaultValue: 'Dark Mode' })}
        </button>
        <div className="wl-menu-divider" />
        <Link to="/auth/logging-out" className="wl-menu-item">
          <LogoutOutlined />
          {t('logOut', { defaultValue: 'Log Out' })}
        </Link>
      </div>
    </div>
  );

  return (
    <>
      <Dropdown
        popupRender={() => profileMenu}
        placement="bottomRight"
        trigger={['click']}
        open={dropdownOpen}
        onOpenChange={setDropdownOpen}
      >
        <Tooltip title={t('profileTooltip', { defaultValue: 'Profile' })} open={dropdownOpen ? false : undefined} {...tooltipProps}>
          <button
            type="button"
            className="profile-button"
            aria-label={t('profileTooltip', { defaultValue: 'Profile' })}
          >
            <SingleAvatar
              avatarUrl={currentSession?.avatar_url}
              name={currentSession?.name}
              email={currentSession?.email}
              size={28}
              marginRight={0}
            />
          </button>
        </Tooltip>
      </Dropdown>

      <MobileAppModal open={mobileModalOpen} onClose={() => setMobileModalOpen(false)} />
    </>
  );
};

export default memo(ProfileButton);
