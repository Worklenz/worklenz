import { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { useClientAccess } from '@/hooks/useClientAccess';
import { useResponsive } from '@/hooks/useResponsive';
import { EmptyState, PageHeader } from '@/components/v2';
import {
  InstallBanner,
  InstallSheet,
  InstallSheetHostContext,
  MobileProjectsList,
  NeedsYourDecision,
  useInstallPrompt,
} from '@/features/home';
import { DashboardGrid } from './DashboardGrid';
import { DashboardToolbar } from './DashboardToolbar';
import { useDashboardLayout } from './useDashboardLayout';
import { useUnsavedChangesGuard } from './useUnsavedChangesGuard';
import type { ClientDashboardV2 } from '@/types/v2';

/**
 * Home page body for a client with at least one project.
 * Shows "Needs your decision" first on both desktop and phone. Below it:
 * - On phones (< 768px): a simple projects list with progress (no duplicate widget stack).
 * - On desktop/tablet: the customisable widget grid (with unsaved-changes guard).
 */
export const DashboardContent = ({ data, firstName }: { data: ClientDashboardV2; firstName: string }) => {
  const { t } = useTranslation();
  const { me, invoicesVisible, sections } = useClientAccess();
  const { isMobile } = useResponsive();
  const installPrompt = useInstallPrompt();
  const hasSheetHost = useContext(InstallSheetHostContext);
  const layout = useDashboardLayout(me?.id ?? 'anonymous', {
    invoicesVisible: invoicesVisible && data.unpaid_by_currency !== undefined,
    progressVisible: sections.progress,
  });
  useUnsavedChangesGuard(layout.isDirty, layout.cancel);
  const hasVisibleWidgets = layout.widgets.some(widget => !widget.hidden);

  if (isMobile) {
    return (
      <div>
        <PageHeader
          title={
            firstName
              ? t('home.greeting', { name: firstName, defaultValue: 'Hi {{name}}' })
              : t('dashboard.title', { defaultValue: 'Home' })
          }
        />
        <InstallBanner installPrompt={installPrompt} />
        <NeedsYourDecision dashboard={data} />
        <MobileProjectsList projects={data.projects} />
        {!hasSheetHost && (
          <InstallSheet
            installPrompt={installPrompt}
            workspaceName={me?.operatorName || t('app.name', { defaultValue: 'Client Portal' })}
          />
        )}
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={t('dashboard.title', { defaultValue: 'Home' })}
        subtitle={t('dashboard.welcomeBack', {
          name: firstName,
          defaultValue: 'Welcome back, {{name}}. Here is where your projects stand.',
        })}
        extra={<DashboardToolbar layout={layout} />}
      />
      <NeedsYourDecision dashboard={data} />
      {hasVisibleWidgets ? (
        <DashboardGrid data={data} layout={layout} />
      ) : (
        <EmptyState
          title={t('dashboard.customize.emptyTitle', { defaultValue: 'Your overview has no widgets' })}
          description={t('dashboard.customize.emptyHelp', { defaultValue: 'Choose Customise, then Add widget to bring some back.' })}
        />
      )}
    </div>
  );
};
