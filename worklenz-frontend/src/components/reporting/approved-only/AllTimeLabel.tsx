import type { CSSProperties } from 'react';
import { Tag } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useReportsApprovedOnly } from '@/features/timesheets/useReportsApprovedOnly';

/**
 * The header of a report that still counts every log while the organization's other reports count
 * approved time only. Nothing while the setting is off.
 */
export const AllTimeLabel = ({ style }: { style?: CSSProperties }) =>
  useReportsApprovedOnly() ? <Label style={style} /> : null;

const Label = ({ style }: { style?: CSSProperties }) => {
  const { t } = useTranslation('time-report');
  return (
    <Tag role="status" style={{ margin: 0, width: 'fit-content', ...style }}>
      {t('approvedOnly.allTime', { defaultValue: 'All logged time' })}
    </Tag>
  );
};
