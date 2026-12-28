import React from 'react';
import { useTranslation } from 'react-i18next';
import { useGetDashboardV2Query } from '@/store/api-v2';
import { useClientAccess } from '@/hooks/useClientAccess';
import { useResponsive } from '@/hooks/useResponsive';
import { EmptyState, PageHeader, QueryState } from '@/components/v2';
import { DashboardContent } from '@/features/dashboard/DashboardContent';
import { InstallBanner, InstallSheet, InstallSheetHostContext, useInstallPrompt } from '@/features/home';

/**
 * Action-oriented home page (spec #2526 + Phase 2 Needs your decision).
 * Above the customisable desktop widget grid (or simple phone projects list),
 * shows approvals, change requests waiting for info, unread messages, and
 * unpaid invoices balance when billing is visible.
 */
export const DashboardPage: React.FC = () => {
  const { t } = useTranslation();
  const query = useGetDashboardV2Query();
  const { me } = useClientAccess();
  const { isMobile } = useResponsive();
  const installPrompt = useInstallPrompt();
  const hasSheetHost = React.useContext(InstallSheetHostContext);
  const firstName = me?.name.split(' ')[0] ?? '';

  return (
    <QueryState {...query} refetch={query.refetch}>
      {query.data && query.data.projects.length === 0 ? (
        <>
          <PageHeader
            title={
              isMobile && firstName
                ? t('home.greeting', { name: firstName, defaultValue: 'Hi {{name}}' })
                : t('dashboard.title', { defaultValue: 'Home' })
            }
            subtitle={t('dashboard.welcomeName', { name: firstName, defaultValue: 'Welcome, {{name}}.' })}
          />
          {isMobile && <InstallBanner installPrompt={installPrompt} />}
          <EmptyState
            title={t('dashboard.noProjects', { defaultValue: 'No projects are shared with you yet' })}
            description={t('dashboard.noProjectsHelp', {
              defaultValue:
                'When your project contact assigns you to a project, it appears here. Nothing from their workspace is shown until then.',
            })}
          />
          {!hasSheetHost && (
            <InstallSheet
              installPrompt={installPrompt}
              workspaceName={me?.operatorName || t('app.name', { defaultValue: 'Client Portal' })}
            />
          )}
        </>
      ) : (
        query.data && <DashboardContent data={query.data} firstName={firstName} />
      )}
    </QueryState>
  );
};

export default DashboardPage;
