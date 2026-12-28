import type { ReactNode } from 'react';
import { Badge, Tabs, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useGetMyWeekQuery } from '@/api/timesheets/timesheets.api';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useTimesheetRole, type TimesheetRole } from '@/features/timesheets/useTimesheetRole';
import { MyWeekTab } from './my-week/MyWeekTab';

const TAB_PARAM = 'tab';

interface TimesheetTab {
  key: string;
  label: ReactNode;
  /** Decided only from the capabilities answer. */
  visible: (role: TimesheetRole) => boolean;
  content: ReactNode;
}

/** Tabs are added here, one per step (Approvals, Approvers, Reports). S5a ships My week only. */
export const TimesheetsPage = () => {
  const { t } = useTranslation('timesheets');
  const role = useTimesheetRole();
  const [searchParams, setSearchParams] = useSearchParams();
  useDocumentTitle(t('page.title', { defaultValue: 'My Timesheet' }));

  // The same query as My week, so this reads its cache and costs no extra request.
  const { data: week } = useGetMyWeekQuery(searchParams.get('week') ?? undefined, {
    skip: !role.hasTimesheet || role.approvalsLocked,
  });
  const rejected = role.approvalsLocked ? 0 : (week?.rejectedWeeks.length ?? 0);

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
                {t('tabs.rejectedCount', { count: rejected, defaultValue: '{{count}} rejected weeks' })}
              </span>
            </>
          )}
        </span>
      ),
      visible: current => current.hasTimesheet,
      content: <MyWeekTab />,
    },
  ];
  const visibleTabs = tabs.filter(tab => tab.visible(role));
  const requested = searchParams.get(TAB_PARAM);
  const active = visibleTabs.find(tab => tab.key === requested) ?? visibleTabs[0];

  return (
    <div className="flex flex-col gap-4 p-4">
      <Typography.Title level={4} style={{ margin: 0 }}>
        {t('page.title', { defaultValue: 'My Timesheet' })}
      </Typography.Title>
      {visibleTabs.length > 0 && (
        <Tabs
          activeKey={active?.key}
          onChange={key => {
            const next = new URLSearchParams(searchParams);
            next.set(TAB_PARAM, key);
            next.delete('week');
            setSearchParams(next);
          }}
          items={visibleTabs.map(tab => ({ key: tab.key, label: tab.label, children: tab.content }))}
        />
      )}
    </div>
  );
};
