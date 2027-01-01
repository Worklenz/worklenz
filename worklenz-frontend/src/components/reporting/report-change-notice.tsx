import React from 'react';
import { useTranslation } from 'react-i18next';

interface ReportChangeNoticeProps {
  /** Entries added or edited since the viewer last saw this report. */
  changed?: number | null;
  /** Entries deleted, or moved out of the report, since then. */
  removed?: number | null;
}

const ReportChangeNotice: React.FC<ReportChangeNoticeProps> = ({ changed, removed }) => {
  const { t } = useTranslation('time-report');
  if (!changed && !removed) return null;
  return (
    <div role="status" style={{ color: 'var(--ant-color-warning)' }}>
      {!!changed && (
        <div>
          {t('periodChangedNotice', {
            defaultValue: 'Time entries added or edited for this period since you last viewed it: {{entries}}',
            entries: changed,
          })}
        </div>
      )}
      {!!removed && (
        <div>
          {t('periodRemovedNotice', {
            defaultValue: 'Time entries deleted or moved out of this report since you last viewed it: {{entries}}',
            entries: removed,
          })}
        </div>
      )}
    </div>
  );
};

export default ReportChangeNotice;
