import { useEffect, useState } from 'react';
import { Card, Divider, Flex, Switch, Typography, message } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { profileSettingsApiService } from '@/api/settings/profile/profile-settings.api.service';
import { useTimesheetRole } from '@/features/timesheets/useTimesheetRole';
import { ITimesheetEmailSettings } from '@/types/settings/notifications.types';
import logger from '@/utils/errorLogger';

/** The two timesheet email switches. Shown only to people who have timesheets to submit or approve. */
export const TimesheetEmailSettings = () => {
  const { t } = useTranslation('settings/notifications');
  const role = useTimesheetRole();
  const visible = role.hasTimesheet || role.isApprover;
  const [settings, setSettings] = useState<ITimesheetEmailSettings>();
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!visible) return;
    profileSettingsApiService
      .getTimesheetEmailSettings()
      .then(res => res.done && setSettings(res.body))
      .catch(error => logger.error('Error fetching timesheet email settings', error));
  }, [visible]);

  if (!visible) return null;

  const save = async (change: Partial<ITimesheetEmailSettings>) => {
    const failed = () =>
      message.error(
        t('timesheetEmailsError', { defaultValue: 'Could not save your timesheet email settings.' })
      );
    setIsSaving(true);
    try {
      const res = await profileSettingsApiService.updateTimesheetEmailSettings(change);
      if (res.done) setSettings(res.body);
      else failed();
    } catch (error) {
      logger.error('Error saving timesheet email settings', error);
      failed();
    } finally {
      setIsSaving(false);
    }
  };

  const rows = [
    {
      key: 'timesheet_approval_emails' as const,
      title: t('timesheetApprovalEmailsTitle', { defaultValue: 'Timesheet approval emails' }),
      description: t('timesheetApprovalEmailsDescription', {
        defaultValue:
          'Timesheets waiting for your approval, and your own being approved or reopened.',
      }),
    },
    {
      key: 'timesheet_reminder_emails' as const,
      title: t('timesheetReminderEmailsTitle', { defaultValue: 'Timesheet reminder emails' }),
      description: t('timesheetReminderEmailsDescription', {
        defaultValue: 'Reminders to submit your timesheet.',
      }),
    },
  ];

  return (
    <Card
      style={{ width: '100%' }}
      title={
        <Flex vertical gap={4} style={{ padding: '4px 0' }}>
          <Typography.Title level={4} style={{ marginBlockEnd: 0 }}>
            {t('timesheetSectionTitle', { defaultValue: 'Timesheet Emails' })}
          </Typography.Title>
          <Typography.Text type="secondary" style={{ fontWeight: 400, whiteSpace: 'normal' }}>
            {t('timesheetSectionDescription', {
              defaultValue:
                'Applies to all your teams in this organization. Rejection emails are always sent.',
            })}
          </Typography.Text>
        </Flex>
      }
    >
      {rows.map((row, index) => (
        <Flex vertical gap={8} key={row.key}>
          {index > 0 && <Divider style={{ marginBlock: 4 }} />}
          <Flex gap={10} align="center">
            <Switch
              size="small"
              aria-label={row.title}
              checked={!!settings?.[row.key]}
              disabled={!settings || isSaving}
              onChange={checked => save({ [row.key]: checked })}
            />
            <Typography.Title level={5} style={{ marginBlockEnd: 0 }}>
              {row.title}
            </Typography.Title>
          </Flex>
          <Typography.Text type="secondary">{row.description}</Typography.Text>
        </Flex>
      ))}
    </Card>
  );
};
