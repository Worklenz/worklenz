import type { ReactNode } from 'react';
import { Tabs, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useTimesheetRole, type TimesheetRole } from '@/features/timesheets/useTimesheetRole';
import { MyWeekTab } from './my-week/MyWeekTab';

const TAB_PARAM = 'tab';

interface TimesheetTab {
  key: string;
  label: string;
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

  const tabs: TimesheetTab[] = [
    {
      key: 'my-week',
      label: t('tabs.myWeek', { defaultValue: 'My week' }),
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
      {visibleTabs.length > 1 ? (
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
      ) : (
        active?.content
      )}
    </div>
  );
};
