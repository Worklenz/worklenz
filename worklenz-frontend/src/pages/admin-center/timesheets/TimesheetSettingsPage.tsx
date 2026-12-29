import { useState } from 'react';
import { Alert, Button, Flex, Skeleton } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import {
  useGetTimesheetSettingsQuery,
  useUpdateTimesheetSettingsMutation,
} from '@/api/timesheets/timesheets.api';
import WorklenzPageHeader from '@/components/common/WorklenzPageHeader';
import { useTimesheetTracking } from '@/features/timesheets/useTimesheetTracking';
import { evt_timesheets_enabled } from '@/shared/worklenz-analytics-events';
import { TimesheetUpgradePreview } from '@/components/upgrade/TimesheetUpgradePreview';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import type { ITimesheetSettings } from '@/types/timesheets/timesheets.types';
import { MemberSettingsTable } from './MemberSettingsTable';
import { SettingsSections } from './SettingsSections';

const ERRORS: Record<string, string> = {
  WEEK_START_LOCKED: 'The week start cannot change once timesheets exist.',
  DEADLINE_ORDER: 'The approval deadline cannot be before the submission deadline.',
  INVALID_SETTING: 'One of the values is not allowed. Check the fields and save again.',
};

/** Admin Center > Settings > Timesheets. */
const TimesheetSettingsPage = () => {
  const { t } = useTranslation('timesheets');
  const title = t('settings.title', { defaultValue: 'Timesheets' });
  useDocumentTitle(title);
  const { data, isLoading, isError, refetch } = useGetTimesheetSettingsQuery(undefined, {
    refetchOnMountOrArgChange: true,
  });
  const [update, updating] = useUpdateTimesheetSettingsMutation();
  const track = useTimesheetTracking();
  const [changes, setChanges] = useState<Partial<ITimesheetSettings>>({});
  const [result, setResult] = useState<'saved' | string | null>(null);

  const save = async (body: Partial<ITimesheetSettings>) => {
    setResult(null);
    try {
      const turningOn = body.enabled === true && data?.settings.enabled === false;
      await update(body).unwrap();
      if (turningOn) track(evt_timesheets_enabled);
      setChanges({});
      setResult('saved');
    } catch (error) {
      const code = (error as { data?: { body?: { code?: string } } })?.data?.body?.code;
      setResult(code && ERRORS[code] ? code : 'generic');
    }
  };

  const content = () => {
    if (isLoading) {
      return (
        <div
          role="status"
          aria-busy="true"
          aria-label={t('settings.loading', { defaultValue: 'Loading timesheet settings' })}
        >
          <Skeleton active paragraph={{ rows: 6 }} />
        </div>
      );
    }
    if (isError || !data) {
      return (
        <Alert
          type="error"
          showIcon
          message={t('settings.loadError', { defaultValue: 'Could not load timesheet settings' })}
          action={
            <Button size="small" onClick={() => refetch()}>
              {t('common.retry', { defaultValue: 'Try again' })}
            </Button>
          }
        />
      );
    }

    const notice = result && (
      <Alert
        type={result === 'saved' ? 'success' : 'error'}
        showIcon
        closable
        onClose={() => setResult(null)}
        message={
          result === 'saved'
            ? t('settings.saved', { defaultValue: 'Settings saved.' })
            : t(`settings.errors.${result}`, {
                defaultValue: ERRORS[result] ?? 'Something went wrong. Try again.',
              })
        }
      />
    );

    if (data.approvalsLocked) {
      return (
        <Flex vertical gap={16}>
          {notice}
          {data.settings.enabled && (
            <Alert
              type="warning"
              showIcon
              message={t('settings.downgraded', {
                defaultValue:
                  'Timesheets are still on, but your plan no longer includes approvals.',
              })}
              action={
                <Button
                  size="small"
                  loading={updating.isLoading}
                  onClick={() => save({ enabled: false })}
                >
                  {t('settings.turnOff', { defaultValue: 'Turn timesheets off' })}
                </Button>
              }
            />
          )}
          <TimesheetUpgradePreview source="timesheet_settings_preview" />
        </Flex>
      );
    }

    const draft = { ...data.settings, ...changes };
    const dirty = (Object.keys(changes) as (keyof ITimesheetSettings)[]).filter(
      name => changes[name] !== data.settings[name]
    );

    return (
      <Flex vertical gap={22}>
        {notice}
        <SettingsSections
          reply={data}
          draft={draft}
          onChange={change => {
            setResult(null);
            setChanges(current => ({ ...current, ...change }));
          }}
        />
        <div>
          <Button
            type="primary"
            loading={updating.isLoading}
            disabled={dirty.length === 0}
            onClick={() => save(Object.fromEntries(dirty.map(name => [name, draft[name]])))}
          >
            {t('settings.save', { defaultValue: 'Save changes' })}
          </Button>
        </div>
        <MemberSettingsTable defaultHours={data.settings.weeklyHours ?? data.computedWeeklyHours} />
      </Flex>
    );
  };

  return (
    <div style={{ width: '100%' }}>
      <WorklenzPageHeader title={<span>{title}</span>} style={{ padding: '16px 0' }} />
      {content()}
    </div>
  );
};

export default TimesheetSettingsPage;
