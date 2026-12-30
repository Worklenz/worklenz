import { useState, type ReactNode } from 'react';
import { Badge, Button, Modal, SettingOutlined, Tabs, Tooltip, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useGetMyWeekQuery, useGetPendingCountQuery } from '@/api/timesheets/timesheets.api';
import { TimesheetComplianceReport } from '@/components/reporting/timesheet-compliance/TimesheetComplianceReport';
import { TimesheetUpgradePreview } from '@/components/upgrade/TimesheetUpgradePreview';
import { useAuthService } from '@/hooks/useAuth';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useTimesheetLiveRefresh } from '@/features/timesheets/useTimesheetLiveRefresh';
import { useTimesheetRole, type TimesheetRole } from '@/features/timesheets/useTimesheetRole';
import { TimesheetSettingsPanel } from '../admin-center/timesheets/TimesheetSettingsPanel';
import { ApprovalsTab } from './approvals/ApprovalsTab';
import { ApproversTab } from './approvers/ApproversTab';
import { MyWeekTab } from './my-week/MyWeekTab';

const TAB_PARAM = 'tab';

interface TimesheetTab {
  key: string;
  label: ReactNode;
  /** Decided only from the capabilities answer. */
  visible: (role: TimesheetRole) => boolean;
  content: ReactNode;
}

/** Tabs are added here, one per step. */
export const TimesheetsPage = () => {
  const { t } = useTranslation('timesheets');
  const role = useTimesheetRole();
  const [searchParams, setSearchParams] = useSearchParams();
  useDocumentTitle(t('page.title', { defaultValue: 'My Timesheet' }));
  useTimesheetLiveRefresh();

  const authService = useAuthService();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const showApprovals = role.isApprover && !role.approvalsLocked;
  // Without the plan, only Owners and Admins see the tab, with a preview in it.
  const showLockedApprovals = role.isOrgAdmin && role.approvalsLocked;
  const requested = searchParams.get(TAB_PARAM);
  // ?week= belongs to whichever tab is open; My week's badge reads its own week only while it is.
  const showApprovers = role.canManageApprovers && !role.approvalsLocked;
  const onMyWeek =
    role.hasTimesheet &&
    !((showApprovals || showLockedApprovals) && requested === 'approvals') &&
    !(showApprovers && (requested === 'approvers' || requested === 'reports'));

  // The same query as My week, so this reads its cache and costs no extra request.
  const { data: week } = useGetMyWeekQuery(
    onMyWeek ? (searchParams.get('week') ?? undefined) : undefined,
    {
      skip: !role.hasTimesheet || role.approvalsLocked,
    }
  );
  const rejected = role.approvalsLocked ? 0 : (week?.rejectedWeeks.length ?? 0);
  const { data: pending } = useGetPendingCountQuery(undefined, {
    skip: !showApprovals,
    refetchOnMountOrArgChange: 60,
  });
  const waiting = showApprovals ? (pending?.count ?? 0) : 0;

  const tabs: TimesheetTab[] = [
    {
      key: 'my-week',
      label: (
        <span className="inline-flex items-center gap-2">
          {t('tabs.myWeek', { defaultValue: 'My week' })}
          {rejected > 0 && (
            <>
              <span aria-hidden="true">
                <Badge count={rejected} />
              </span>
              <span className="sr-only">
                {t('tabs.rejectedCount', {
                  count: rejected,
                  defaultValue: '{{count}} rejected weeks',
                })}
              </span>
            </>
          )}
        </span>
      ),
      visible: current => current.hasTimesheet,
      content: <MyWeekTab />,
    },
    {
      key: 'approvals',
      label: (
        <span className="inline-flex items-center gap-2">
          {t('tabs.approvals', { defaultValue: 'Approvals' })}
          {waiting > 0 && (
            <>
              <span aria-hidden="true">
                <Badge count={waiting} />
              </span>
              <span className="sr-only">
                {t('tabs.waitingCount', {
                  count: waiting,
                  defaultValue: '{{count}} timesheets waiting',
                })}
              </span>
            </>
          )}
        </span>
      ),
      visible: current => (current.approvalsLocked ? current.isOrgAdmin : current.isApprover),
      content: role.approvalsLocked ? (
        <TimesheetUpgradePreview source="timesheet_approvals_preview" />
      ) : (
        <ApprovalsTab />
      ),
    },
    {
      key: 'approvers',
      label: t('tabs.approvers', { defaultValue: 'Approvers' }),
      visible: current => current.canManageApprovers && !current.approvalsLocked,
      content: <ApproversTab />,
    },
    {
      key: 'reports',
      label: t('tabs.reports', { defaultValue: 'Reports' }),
      visible: current => current.canManageApprovers && !current.approvalsLocked,
      content: <TimesheetComplianceReport />,
    },
  ];
  const visibleTabs = tabs.filter(tab => tab.visible(role));
  const active = visibleTabs.find(tab => tab.key === requested) ?? visibleTabs[0];

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex items-center justify-between gap-4">
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t('page.title', { defaultValue: 'My Timesheet' })}
        </Typography.Title>
        {/* The Admin Center admits by the current team's role, so both must agree. */}
        {role.isOrgAdmin && authService.isOwnerOrAdmin() && (
          <>
            <Tooltip title={t('page.settings', { defaultValue: 'Settings' })}>
              <Button
                icon={<SettingOutlined />}
                aria-label={t('page.settings', { defaultValue: 'Settings' })}
                onClick={() => setSettingsOpen(true)}
              />
            </Tooltip>
            <Modal
              title={t('page.settingsTitle', { defaultValue: 'Timesheet settings' })}
              open={settingsOpen}
              onCancel={() => setSettingsOpen(false)}
              footer={null}
              width={800}
              centered
              // A stray click outside must not throw away unsaved changes.
              maskClosable={false}
              destroyOnHidden
              styles={{ body: { maxHeight: 'calc(100vh - 160px)', overflowY: 'auto' } }}
            >
              <TimesheetSettingsPanel />
            </Modal>
          </>
        )}
      </div>
      {visibleTabs.length > 0 && (
        <Tabs
          activeKey={active?.key}
          onChange={key => {
            const next = new URLSearchParams(searchParams);
            next.set(TAB_PARAM, key);
            next.delete('week');
            next.delete('open');
            setSearchParams(next);
          }}
          // Only the open tab is mounted: both read ?week=, each with its own limits.
          items={visibleTabs.map(tab => ({
            key: tab.key,
            label: tab.label,
            children: tab.key === active?.key ? tab.content : null,
          }))}
        />
      )}
    </div>
  );
};
