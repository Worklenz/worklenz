import { useTranslation } from 'react-i18next';
import WorklenzPageHeader from '@/components/common/WorklenzPageHeader';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { TimesheetSettingsPanel } from './TimesheetSettingsPanel';

/** Admin Center > Settings > Timesheets. */
const TimesheetSettingsPage = () => {
  const { t } = useTranslation('timesheets');
  const title = t('settings.title', { defaultValue: 'Timesheets' });
  useDocumentTitle(title);

  return (
    <div style={{ width: '100%' }}>
      <WorklenzPageHeader title={<span>{title}</span>} style={{ padding: '16px 0' }} />
      <TimesheetSettingsPanel />
    </div>
  );
};

export default TimesheetSettingsPage;
