import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ConfigProvider,
  CrownOutlined,
  Flex,
  PushpinFilled,
  PushpinOutlined,
  Tooltip,
} from '@/shared/antd-imports';

export interface ProjectTabLabelProps {
  label: React.ReactNode;
  disabled?: boolean;
  disabledReason?: string;
  showPin: boolean;
  isPinned?: boolean;
  onPin?: () => void;
}

export const ProjectTabLabel: React.FC<ProjectTabLabelProps> = ({
  label,
  disabled = false,
  disabledReason,
  showPin,
  isPinned = false,
  onPin,
}) => {
  const { t } = useTranslation('project-view');

  return (
    <Tooltip title={disabled ? disabledReason : undefined} placement="bottom">
      <Flex
        align="center"
        gap={6}
        style={{
          color: 'inherit', // Always use normal color
          opacity: 1, // Always full opacity
          cursor: 'pointer',
        }}
      >
        <span style={{ fontWeight: 500, fontSize: '13px' }}>{label}</span>
        {disabled && (
          <CrownOutlined style={{ fontSize: '14px', color: 'var(--ant-color-warning)', marginLeft: '4px' }} />
        )}
        {showPin && !disabled && (
          <ConfigProvider wave={{ disabled: true }}>
            <Button
              className="borderless-icon-btn"
              size="small"
              type="text"
              style={{
                backgroundColor: 'transparent',
                border: 'none',
                boxShadow: 'none',
                padding: '2px',
                minWidth: 'auto',
                height: 'auto',
                lineHeight: 1,
              }}
              icon={
                isPinned ? (
                  <PushpinFilled
                    style={{
                      fontSize: '12px',
                      color: 'currentColor',
                      transform: 'rotate(-45deg)',
                      transition: 'all 0.3s ease',
                    }}
                  />
                ) : (
                  <PushpinOutlined
                    style={{
                      fontSize: '12px',
                      color: 'currentColor',
                      transition: 'all 0.3s ease',
                    }}
                  />
                )
              }
              onClick={e => {
                e.stopPropagation();
                onPin?.();
              }}
              title={isPinned ? t('unpinTab') : t('pinTab')}
            />
          </ConfigProvider>
        )}
      </Flex>
    </Tooltip>
  );
};
