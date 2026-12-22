import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, DownOutlined, Dropdown, Flex, PlusOutlined, Tooltip } from '@/shared/antd-imports';
import type { MenuProps } from '@/shared/antd-imports';

export interface MoreTabsTriggerProps {
  menu: MenuProps | null;
  isSoftwareProject: boolean;
}

export const MoreTabsTrigger: React.FC<MoreTabsTriggerProps> = ({ menu, isSoftwareProject }) => {
  const { t } = useTranslation('project-view');

  if (!menu) return null;

  if (isSoftwareProject) {
    return (
      <Dropdown menu={menu} trigger={['click']} placement="bottomRight">
        <Button type="text" size="small" aria-haspopup="menu">
          <Flex align="center" gap={4}>
            <span style={{ fontWeight: 500, fontSize: '13px' }}>
              {t('moreTabs', { defaultValue: 'More' })}
            </span>
            <DownOutlined style={{ fontSize: 10 }} />
          </Flex>
        </Button>
      </Dropdown>
    );
  }

  // Regular projects get a "+" right after the last header tab (see project-view.css).
  // The tooltip wraps the dropdown so that Escape can return focus to the button.
  return (
    <Tooltip title={t('moreTabs', { defaultValue: 'More' })}>
      <span style={{ marginInlineStart: 16 }}>
        <Dropdown menu={menu} trigger={['click']} placement="bottomLeft" autoFocus>
          <Button
            type="text"
            size="small"
            icon={<PlusOutlined />}
            aria-haspopup="menu"
            aria-label={t('moreTabs', { defaultValue: 'More' })}
          />
        </Dropdown>
      </span>
    </Tooltip>
  );
};
