import React from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  ConfigProvider,
  PushpinFilled,
  PushpinOutlined,
  Tooltip,
} from '@/shared/antd-imports';

export interface HeaderPinButtonProps {
  isPinned: boolean;
  onChange: (pinned: boolean) => void;
}

export const HeaderPinButton: React.FC<HeaderPinButtonProps> = ({ isPinned, onChange }) => {
  const { t } = useTranslation('project-view');
  const label = isPinned
    ? t('unpinTabFromHeader', { defaultValue: 'Remove from header' })
    : t('pinTabToHeader', { defaultValue: 'Show in header' });

  return (
    <Tooltip title={label} placement="left">
      {/* Toggling the pin must not also navigate to the tab or close the menu. */}
      <span onClick={e => e.stopPropagation()}>
        <ConfigProvider wave={{ disabled: true }}>
          <Button
            className="borderless-icon-btn"
            size="small"
            type="text"
            aria-label={label}
            aria-pressed={isPinned}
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
                    fontSize: 12,
                    color: 'currentColor',
                    transform: 'rotate(-45deg)',
                    transition: 'all 0.3s ease',
                  }}
                />
              ) : (
                <PushpinOutlined
                  style={{ fontSize: 12, color: 'currentColor', transition: 'all 0.3s ease' }}
                />
              )
            }
            onClick={() => onChange(!isPinned)}
            onKeyDown={event => {
              if (event.key === 'Enter') event.stopPropagation();
            }}
          />
        </ConfigProvider>
      </span>
    </Tooltip>
  );
};
