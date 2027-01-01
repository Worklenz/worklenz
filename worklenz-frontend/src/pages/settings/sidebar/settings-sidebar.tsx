import {
  ConfigProvider,
  Collapse,
  Flex,
  Input,
  SearchOutlined,
  DownOutlined,
  theme,
  Typography,
} from '@/shared/antd-imports';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { settingsItems, getAccessibleSettings } from '@/lib/settings/settings-constants';
import { useAuthService } from '@/hooks/useAuth';
import { useEffect, useMemo, useState } from 'react';

const normalizeSearchText = (value: string) =>
  value
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const SettingSidebar: React.FC = () => {
  const location = useLocation();
  const { t } = useTranslation('settings/sidebar');
  const currentSession = useAuthService().getCurrentSession();
  const isOwnerOrAdmin = useAuthService().isOwnerOrAdmin();
  const [searchValue, setSearchValue] = useState('');
  const { token } = theme.useToken();

  const getCurrentActiveKey = () => {
    const pathParts = location.pathname.split('/worklenz/settings/');
    if (pathParts.length < 2) return '';
    const currentPath = pathParts[1].replace(/\/+$/, '');
    // Match the full endpoint so add-on pages with nested endpoints are selected too.
    return (
      settingsItems.find(
        item => currentPath === item.endpoint || currentPath.startsWith(`${item.endpoint}/`)
      )?.key ?? ''
    );
  };

  const activeKey = getCurrentActiveKey();

  const [expandedGroupKeys, setExpandedGroupKeys] = useState<string[]>([]);
  const [hasInitializedExpansion, setHasInitializedExpansion] = useState(false);

  const groupedSettings = useMemo(
    () =>
      getAccessibleSettings(isOwnerOrAdmin, currentSession)
        .filter(item => item.showInSidebar !== false)
        .reduce<
    Array<{
      key: string;
      label: string;
      isDangerous?: boolean;
      items: typeof settingsItems;
    }>
  >((groups, item) => {
          if (!item.groupKey) {
            return groups;
          }

          const groupLabel = t(item.groupKey, {
            defaultValue: item.groupDefaultValue ?? item.groupKey,
          });
          const itemLabel = t(item.name, { defaultValue: item.defaultValue });
          const itemSearchMetadata = t(`${item.key}-search`, {
            defaultValue: '',
          });
          const normalizedQuery = normalizeSearchText(searchValue);
          const normalizedGroupLabel = normalizeSearchText(groupLabel);
          const normalizedItemLabel = normalizeSearchText(itemLabel);
          const normalizedItemSearchMetadata = normalizeSearchText(itemSearchMetadata);
          const matchesSearch =
            normalizedQuery.length === 0 ||
            normalizedGroupLabel.includes(normalizedQuery) ||
            normalizedItemLabel.includes(normalizedQuery) ||
            normalizedItemSearchMetadata.includes(normalizedQuery);

          if (!matchesSearch) {
            return groups;
          }

          const existingGroup = groups.find(group => group.key === item.groupKey);
          if (existingGroup) {
            existingGroup.items.push(item);
            return groups;
          }

          groups.push({
            key: item.groupKey,
            label: groupLabel,
            isDangerous: item.groupKey === 'danger-zone',
            items: [item],
          });

          return groups;
        }, []),
    [currentSession, isOwnerOrAdmin, searchValue, t]
  );

  useEffect(() => {
    if (hasInitializedExpansion || groupedSettings.length === 0) return;

    const firstGroupKey = groupedSettings[0].key;
    const activeGroupKey = groupedSettings.find(group =>
      group.items.some(item => item.key === activeKey)
    )?.key;

    setExpandedGroupKeys(
      activeGroupKey && activeGroupKey !== firstGroupKey
        ? [firstGroupKey, activeGroupKey]
        : [firstGroupKey]
    );
    setHasInitializedExpansion(true);
  }, [groupedSettings, activeKey, hasInitializedExpansion]);

  const isSearching = normalizeSearchText(searchValue).length > 0;
  const visibleExpandedKeys = isSearching
    ? groupedSettings.map(group => group.key)
    : expandedGroupKeys;

  return (
    <ConfigProvider
      theme={{
        components: {
          Input: {
            activeBorderColor: token.colorPrimary,
            hoverBorderColor: token.colorBorder,
          },
        },
      }}
    >
      <Flex
        vertical
        gap={12}
        style={{ width: '100%' }}
      >
        <Input
          allowClear
          value={searchValue}
          onChange={event => setSearchValue(event.target.value)}
          placeholder={t('searchSettings', { defaultValue: 'Search settings...' })}
          prefix={<SearchOutlined style={{ color: token.colorTextTertiary }} />}
          aria-label={t('searchSettings', { defaultValue: 'Search settings...' })}
        />

        <Collapse
          ghost
          className="wl-side-groups"
          activeKey={visibleExpandedKeys}
          onChange={keys => setExpandedGroupKeys(Array.isArray(keys) ? keys : [keys])}
          expandIcon={({ isActive }) => (
            <DownOutlined
              style={{
                fontSize: 11,
                color: token.colorTextSecondary,
                transition: 'transform 0.2s',
                transform: isActive ? 'rotate(0deg)' : 'rotate(-90deg)',
              }}
            />
          )}
          items={groupedSettings.map(group => ({
            key: group.key,
            label: (
              <Typography.Text
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: group.isDangerous ? token.colorError : token.colorTextSecondary,
                }}
              >
                {group.label}
              </Typography.Text>
            ),
            children: (
              <Flex vertical gap={2}>
                {group.items.map(item => {
                  const isActive = activeKey === item.key;

                  return (
                    <Link
                      key={item.key}
                      to={`/worklenz/settings/${item.endpoint}`}
                      aria-current={isActive ? 'page' : undefined}
                      className={`wl-side-link${item.isDangerous ? ' wl-side-link-danger' : ''}`}
                    >
                      <span className="wl-side-link-icon" aria-hidden="true">
                        {item.icon}
                      </span>
                      {t(item.name, { defaultValue: item.defaultValue })}
                    </Link>
                  );
                })}
              </Flex>
            ),
          }))}
        />
      </Flex>
    </ConfigProvider>
  );
};

export default SettingSidebar;
