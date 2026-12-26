import type React from 'react';
import {
  Badge,
  Divider,
  DownloadOutlined,
  Drawer,
  LogoutOutlined,
  SettingOutlined,
  UserOutlined,
  theme,
} from '@/shared/antd-imports';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useNavBadges } from '@/hooks/useNavBadges';
import { logoutUser } from '@/store/slices/authSlice';
import { activeNavKey, useNavItems } from './navigation';

interface MoreSheetProps {
  open: boolean;
  onClose: () => void;
  showInstall: boolean;
  onOpenInstall: () => void;
}

/**
 * Bottom sheet opened by "More" on phones: secondary nav items (Requests, Invoices when visible),
 * Settings, Account, Install app (when not standalone), and Sign out.
 */
export const MoreSheet = ({ open, onClose, showInstall, onOpenInstall }: MoreSheetProps) => {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const badges = useNavBadges();
  const items = useNavItems();
  const active = activeNavKey(location.pathname);

  const moreItems = items.filter(item => item.phonePlacement === 'more');

  const signOut = async () => {
    onClose();
    await dispatch(logoutUser());
    navigate('/auth/login', { replace: true });
  };

  const rowStyle = (isActive: boolean, danger = false): React.CSSProperties => ({
    display: 'flex',
    alignItems: 'center',
    gap: 14,
    width: '100%',
    minHeight: 48,
    padding: '10px 16px',
    border: 'none',
    borderRadius: token.borderRadius,
    background: isActive ? 'var(--portal-brand-tint)' : 'transparent',
    color: danger ? token.colorError : token.colorText,
    fontSize: 15,
    fontWeight: isActive ? 600 : 400,
    textAlign: 'start',
    textDecoration: 'none',
    cursor: 'pointer',
  });

  return (
    <Drawer
      rootClassName="portal-bottom-sheet"
      placement="bottom"
      height="auto"
      open={open}
      onClose={onClose}
      title={t('navigation.more', { defaultValue: 'More' })}
      styles={{ body: { padding: '8px 12px', paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' } }}
    >
      <nav aria-label={t('navigation.moreMenuLabel', { defaultValue: 'More navigation' })}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {moreItems.map(item => {
            const label = t(item.name, { defaultValue: item.defaultLabel });
            const count = item.badge ? badges[item.badge] : 0;
            const isActive = active === item.key;
            return (
              <Link
                key={item.key}
                to={`/${item.endpoint}`}
                onClick={onClose}
                aria-current={isActive ? 'page' : undefined}
                aria-label={count > 0 ? `${label} (${count})` : label}
                className="portal-brand-hover"
                style={rowStyle(isActive)}
              >
                <span aria-hidden style={{ fontSize: 18, display: 'flex', color: 'inherit' }}>
                  {item.icon}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>{label}</span>
                {count > 0 && <Badge count={count} />}
              </Link>
            );
          })}

          <Divider style={{ margin: '8px 0' }} />

          <Link
            to="/settings"
            onClick={onClose}
            aria-current={active === 'settings' ? 'page' : undefined}
            className="portal-brand-hover"
            style={rowStyle(active === 'settings')}
          >
            <SettingOutlined aria-hidden style={{ fontSize: 18 }} />
            <span style={{ flex: 1 }}>{t('navigation.settings', { defaultValue: 'Settings' })}</span>
          </Link>

          <Link
            to="/account"
            onClick={onClose}
            aria-current={active === 'account' ? 'page' : undefined}
            className="portal-brand-hover"
            style={rowStyle(active === 'account')}
          >
            <UserOutlined aria-hidden style={{ fontSize: 18 }} />
            <span style={{ flex: 1 }}>{t('navigation.account', { defaultValue: 'Account' })}</span>
          </Link>

          {showInstall && (
            <button
              type="button"
              onClick={onOpenInstall}
              className="portal-brand-hover"
              style={rowStyle(false)}
            >
              <DownloadOutlined aria-hidden style={{ fontSize: 18 }} />
              <span style={{ flex: 1 }}>{t('navigation.installApp', { defaultValue: 'Install app' })}</span>
            </button>
          )}

          <Divider style={{ margin: '8px 0' }} />

          <button
            type="button"
            onClick={() => void signOut()}
            className="portal-brand-hover"
            style={rowStyle(false, true)}
          >
            <LogoutOutlined aria-hidden style={{ fontSize: 18 }} />
            <span style={{ flex: 1 }}>{t('user.signOut', { defaultValue: 'Sign out' })}</span>
          </button>
        </div>
      </nav>
    </Drawer>
  );
};
