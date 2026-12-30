import React from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox, Tooltip } from '@/shared/antd-imports';

export interface HeaderPinCheckboxProps {
  isPinned: boolean;
  onChange: (pinned: boolean) => void;
}

export const HeaderPinCheckbox: React.FC<HeaderPinCheckboxProps> = ({ isPinned, onChange }) => {
  const { t } = useTranslation('project-view');

  return (
    <Tooltip
      title={
        isPinned
          ? t('unpinTabFromHeader', { defaultValue: 'Remove from header' })
          : t('pinTabToHeader', { defaultValue: 'Show in header' })
      }
      placement="left"
    >
      {/* Toggling the checkbox must not also navigate to the tab or close the menu */}
      <span onClick={e => e.stopPropagation()}>
        <Checkbox checked={isPinned} onChange={e => onChange(e.target.checked)} />
      </span>
    </Tooltip>
  );
};
