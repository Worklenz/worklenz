import { Badge, MoreOutlined, theme } from '@/shared/antd-imports';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useNavBadges } from '@/hooks/useNavBadges';
import { useAppSelector } from '@/hooks/useAppSelector';
import { BOTTOM_BAR_HEIGHT, activeNavKey, useNavItems } from './navigation';

interface PhoneBottomNavProps {
  moreOpen: boolean;
  onOpenMore: () => void;
}

/**
 * Fixed bottom navigation bar shown below 768px: Home, Projects, Approvals, Messages, More.
 * Uses the same single navigation list as the desktop rail.
 */
export const PhoneBottomNav = ({ moreOpen, onOpenMore }: PhoneBottomNavProps) => {
  const { t } = useTranslation();
  const { token } = theme.useToken();
  const isDark = useAppSelector(state => state.ui.theme) === 'dark';
  const location = useLocation();
  const badges = useNavBadges();
  const items = useNavItems();
  const active = activeNavKey(location.pathname);

  const barItems = items.filter(item => item.phonePlacement === 'bar');
  const moreItems = items.filter(item => item.phonePlacement === 'more');
  const moreBadgeCount = moreItems.reduce((sum, item) => sum + (item.badge ? badges[item.badge] : 0), 0);
  const moreKeys = new Set([...moreItems.map(item => item.key), 'settings', 'account']);
  const isMoreActive = moreOpen || moreKeys.has(active);

  const activePillBg = `color-mix(in srgb, ${token.colorPrimary} ${isDark ? 45 : 22}%, transparent)`;
  const moreLabel = t('navigation.more', { defaultValue: 'More' });

  const itemStyle = (isActive: boolean) => ({
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    minWidth: 44,
    minHeight: 44,
    height: '100%',
    padding: '4px 2px',
    border: 'none',
    background: 'transparent',
    color: isActive ? (isDark ? '#ffffff' : token.colorText) : token.colorTextSecondary,
    fontSize: 11,
    fontWeight: isActive ? 600 : 400,
    lineHeight: 1.2,
    textDecoration: 'none',
    cursor: 'pointer',
    minInlineSize: 0,
  });

  const iconPillStyle = (isActive: boolean) => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 44,
    height: 26,
    borderRadius: 13,
    background: isActive ? activePillBg : 'transparent',
    fontSize: 17,
    transition: 'background-color 150ms ease',
  });

  return (
    <nav
      aria-label={t('navigation.label', { defaultValue: 'Main navigation' })}
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 950,
        height: `calc(${BOTTOM_BAR_HEIGHT}px + env(safe-area-inset-bottom, 0px))`,
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        background: token.colorBgContainer,
        borderTop: `1px solid ${token.colorBorderSecondary}`,
        display: 'grid',
        gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
        alignItems: 'center',
      }}
    >
      {barItems.map(item => {
        const isActive = !moreOpen && active === item.key;
        const label = t(item.name, { defaultValue: item.defaultLabel });
        const count = item.badge ? badges[item.badge] : 0;
        return (
          <Link
            key={item.key}
            to={`/${item.endpoint}`}
            aria-current={isActive ? 'page' : undefined}
            aria-label={count > 0 ? `${label} (${count})` : label}
            style={itemStyle(isActive)}
          >
            <span style={iconPillStyle(isActive)}>
              <Badge count={count} size="small" offset={[6, -2]}>
                <span aria-hidden style={{ display: 'flex', color: 'inherit', fontSize: 17 }}>
                  {item.icon}
                </span>
              </Badge>
            </span>
            <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {label}
            </span>
          </Link>
        );
      })}
      <button
        type="button"
        onClick={onOpenMore}
        aria-expanded={moreOpen}
        aria-label={moreBadgeCount > 0 ? `${moreLabel} (${moreBadgeCount})` : moreLabel}
        style={itemStyle(isMoreActive)}
      >
        <span style={iconPillStyle(isMoreActive)}>
          <Badge count={moreBadgeCount} size="small" offset={[6, -2]}>
            <MoreOutlined aria-hidden style={{ color: 'inherit', fontSize: 19 }} />
          </Badge>
        </span>
        <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {moreLabel}
        </span>
      </button>
    </nav>
  );
};
