import { Card, Flex, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { TIMESHEET_SETTINGS_PATH } from './paths';

/** The way into the timesheet settings from Admin Center > Settings. */
export const TimesheetSettingsCard = () => {
  const { t } = useTranslation('timesheets');
  return (
    <Card>
      <Flex justify="space-between" align="center" gap={16} wrap="wrap">
        <div>
          <Typography.Title level={5} style={{ margin: 0 }}>
            {t('settings.title', { defaultValue: 'Timesheets' })}
          </Typography.Title>
          <Typography.Text type="secondary">
            {t('settings.cardHelp', {
              defaultValue: 'Week, deadlines, approvals and member exemptions.',
            })}
          </Typography.Text>
        </div>
        <Link to={TIMESHEET_SETTINGS_PATH}>
          {t('settings.open', { defaultValue: 'Open timesheet settings' })}
        </Link>
      </Flex>
    </Card>
  );
};
