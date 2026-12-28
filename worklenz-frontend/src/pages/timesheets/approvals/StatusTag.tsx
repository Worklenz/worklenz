import { Tag } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import type { TimesheetStatus } from '@/types/timesheets/timesheets.types';

export const STATUS_LABELS: Record<TimesheetStatus, { color: string; label: string }> = {
  open: { color: 'default', label: 'Not submitted' },
  submitted: { color: 'processing', label: 'Submitted' },
  approved: { color: 'success', label: 'Approved' },
  rejected: { color: 'error', label: 'Rejected' },
};

export const StatusTag = ({ status }: { status: TimesheetStatus }) => {
  const { t } = useTranslation('timesheets');
  const { color, label } = STATUS_LABELS[status];
  return (
    <Tag color={color} style={{ marginInlineEnd: 0 }}>
      {t(`approvals.status.${status}`, { defaultValue: label })}
    </Tag>
  );
};
