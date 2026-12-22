import type { ReactNode } from 'react';
import { Alert, Button, Spin } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import { useTimesheetRole } from '@/features/timesheets/useTimesheetRole';

const FALLBACK_PATH = '/worklenz/home';

/**
 * Shows the timesheet page only to people who have one. While capabilities load it shows a spinner,
 * and it redirects only on a definite hasTimesheet: false. A failed request shows an error with a retry,
 * never a redirect, so a network blip cannot throw the person off the page.
 */
export const TimesheetGuard = ({ children }: { children: ReactNode }) => {
  const { t } = useTranslation('timesheets');
  const { isLoading, isError, hasTimesheet, refetch } = useTimesheetRole();

  if (isLoading) {
    return (
      <div className="flex justify-center p-8" role="status" aria-label={t('guard.loading', { defaultValue: 'Loading' })}>
        <Spin />
      </div>
    );
  }
  if (isError) {
    return (
      <div className="p-4">
        <Alert
          type="error"
          showIcon
          message={t('guard.errorTitle', { defaultValue: 'Could not check your timesheet access' })}
          action={
            <Button size="small" onClick={() => refetch()}>
              {t('common.retry', { defaultValue: 'Try again' })}
            </Button>
          }
        />
      </div>
    );
  }
  if (!hasTimesheet) return <Navigate to={FALLBACK_PATH} replace />;
  return <>{children}</>;
};
