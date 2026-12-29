import { Alert, Flex, Spin, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { TimesheetComplianceReport } from '@/components/reporting/timesheet-compliance/TimesheetComplianceReport';
import { TimesheetUpgradePreview } from '@/components/upgrade/TimesheetUpgradePreview';
import { useTimesheetRole } from '@/features/timesheets/useTimesheetRole';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';

/** The Reports area page. The same report is the Reports tab of My Timesheet. */
const TimesheetComplianceReportPage = () => {
  const { t } = useTranslation('timesheets');
  const role = useTimesheetRole();
  const title = t('compliance.title', { defaultValue: 'Timesheet compliance' });
  useDocumentTitle(title);

  const content = () => {
    if (role.isLoading) return <Spin />;
    if (role.approvalsLocked) {
      return <TimesheetUpgradePreview source="timesheet_approvals_preview" />;
    }
    if (!role.canManageApprovers) {
      return (
        <Alert
          type="info"
          showIcon
          message={t('compliance.unavailable', {
            defaultValue: 'Turn timesheets on to see this report',
          })}
        />
      );
    }
    return <TimesheetComplianceReport />;
  };

  return (
    <Flex vertical gap={12}>
      <Typography.Title level={4} style={{ margin: 0 }}>
        {title}
      </Typography.Title>
      {content()}
    </Flex>
  );
};

export default TimesheetComplianceReportPage;
