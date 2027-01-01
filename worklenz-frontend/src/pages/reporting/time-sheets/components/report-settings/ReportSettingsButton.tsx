import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Checkbox,
  Flex,
  Popover,
  SettingOutlined,
  Typography,
} from '@/shared/antd-imports';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { setArchived } from '@/features/reporting/time-reports/time-reports-overview.slice';

interface ReportSettingsButtonProps {
  /** Runs along with a change of the archived setting, e.g. to go back to the first page. */
  onArchivedChange?: () => void;
  buttonStyle?: React.CSSProperties;
  /** Settings only the current report has, listed below the shared ones. */
  children?: React.ReactNode;
}

/** The settings every time report shares, so that they all count the same projects. */
export const ReportSettingsButton: React.FC<ReportSettingsButtonProps> = ({
  onArchivedChange,
  buttonStyle,
  children,
}) => {
  const { t } = useTranslation('time-report');
  const dispatch = useAppDispatch();
  const archived = useAppSelector(state => state.timeReportsOverviewReducer.archived);
  const [open, setOpen] = useState(false);

  const handleArchivedChange = (includeArchived: boolean) => {
    dispatch(setArchived(includeArchived));
    onArchivedChange?.();
  };

  const title = t('reportSettings', { defaultValue: 'Report Settings' });

  return (
    <Popover
      trigger="click"
      open={open}
      onOpenChange={setOpen}
      placement="bottomLeft"
      title={title}
      content={
        <Flex vertical gap={12} style={{ minWidth: 220 }}>
          <Checkbox checked={archived} onChange={e => handleArchivedChange(e.target.checked)}>
            <Typography.Text>
              {t('includeArchivedProjects', { defaultValue: 'Include Archived Projects' })}
            </Typography.Text>
          </Checkbox>
          {children}
        </Flex>
      }
    >
      <Button icon={<SettingOutlined />} aria-label={title} style={buttonStyle} />
    </Popover>
  );
};
