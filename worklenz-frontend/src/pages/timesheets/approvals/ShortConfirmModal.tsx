import { Modal, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { formatHours } from '@/features/timesheets/format-hours';
import type { ShortWeek } from '@/features/timesheets/useApprovalActions';

interface ShortConfirmModalProps {
  weeks: ShortWeek[];
  onCancel: () => void;
  onConfirm: () => void;
}

/** One confirmation for all the short weeks of an approval. */
export const ShortConfirmModal = ({ weeks, onCancel, onConfirm }: ShortConfirmModalProps) => {
  const { t } = useTranslation('timesheets');
  if (weeks.length === 0) return null;

  return (
    <Modal
      open
      title={t('approvals.short.title', { defaultValue: 'Approve with hours missing?' })}
      okText={t('approvals.short.confirm', { defaultValue: 'Approve anyway' })}
      cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
      onOk={onConfirm}
      onCancel={onCancel}
    >
      <Typography.Paragraph type="secondary">
        {t('approvals.short.body', {
          defaultValue: 'These weeks are below the required hours and are not approved yet.',
        })}
      </Typography.Paragraph>
      <ul>
        {weeks.map(({ target, missingSeconds }) => (
          <li key={target.id}>
            {t('approvals.short.line', {
              name: target.name,
              hours: formatHours(missingSeconds),
              defaultValue: '{{name}}: {{hours}} hrs missing',
            })}
          </li>
        ))}
      </ul>
    </Modal>
  );
};
