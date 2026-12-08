import React from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Flex, Popover, Typography } from '@/shared/antd-imports';
import { LICENSING_SETTINGS } from '@/shared/licensing_settings';

interface CustomColumnUpgradePopoverProps {
  open: boolean;
  onUpgrade: () => void;
  children: React.ReactNode;
}

export const CustomColumnUpgradePopover: React.FC<CustomColumnUpgradePopoverProps> = ({
  open,
  onUpgrade,
  children,
}) => {
  const { t } = useTranslation('task-list-table');

  const popoverTitle = t('customColumns.limitPopover.title', {
    defaultValue: 'Custom Field Limit Reached',
  });

  const popoverBody = t('customColumns.limitPopover.body', {
    defaultValue:
      'You have used all {{limit}} custom fields available on your plan. Upgrade to add unlimited custom fields to your projects.',
    limit: LICENSING_SETTINGS.CUSTOM_FIELDS_LIMIT,
  });

  const popoverContent = (
    <Flex vertical gap={12} style={{ maxWidth: 260 }}>
      <Typography.Text>{popoverBody}</Typography.Text>
      <Button type="primary" size="small" onClick={onUpgrade}>
        {t('customColumns.limitPopover.cta', { defaultValue: 'Upgrade Now' })}
      </Button>
    </Flex>
  );

  return (
    <Popover
      open={open}
      title={popoverTitle}
      content={popoverContent}
      trigger={[]}
      placement="bottomRight"
    >
      {children}
    </Popover>
  );
};
