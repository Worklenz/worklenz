import { useTranslation } from 'react-i18next';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_upgrade_plan_click } from '@/shared/worklenz-analytics-events';
import FeatureUpgradePreview from './FeatureUpgradePreview';
import TimesheetPreviewMockup from './mockups/TimesheetPreviewMockup';

const FEATURES = [
  'Weekly submission with approve and reject',
  'Team Leads and optional approvers',
  'Deadlines, reminders and locked approved weeks',
];

/** The locked state of timesheet approvals. Callers show it to Owners and Admins only. */
export const TimesheetUpgradePreview = ({ source }: { source: string }) => {
  const { t } = useTranslation('upgrade-preview');
  const { trackMixpanelEvent } = useMixpanelTracking();
  return (
    <FeatureUpgradePreview
      title={t('cards.timesheets.title', { defaultValue: 'Timesheet approvals' })}
      description={t('cards.timesheets.description', {
        defaultValue: 'Review and approve your team’s week before it reaches your reports.',
      })}
      features={
        t('cards.timesheets.features', { returnObjects: true, defaultValue: FEATURES }) as string[]
      }
      source={source}
      onCtaClick={() => trackMixpanelEvent(evt_upgrade_plan_click, { source })}
      mockup={<TimesheetPreviewMockup />}
    />
  );
};
