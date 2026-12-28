import { useState } from 'react';
import { Input, Modal, Typography } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';

export type ReasonAction = 'reject' | 'reopen';

interface ReasonModalProps {
  action: ReasonAction;
  name: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}

/** Reject and reopen both need a reason. Mounted only while open, so it starts empty each time. */
export const ReasonModal = ({
  action,
  name,
  busy = false,
  onCancel,
  onConfirm,
}: ReasonModalProps) => {
  const { t } = useTranslation('timesheets');
  const [reason, setReason] = useState('');
  const reject = action === 'reject';

  return (
    <Modal
      open
      title={
        reject
          ? t('approvals.reason.rejectTitle', { name, defaultValue: "Reject {{name}}'s week" })
          : t('approvals.reason.reopenTitle', { name, defaultValue: "Reopen {{name}}'s week" })
      }
      okText={
        reject
          ? t('approvals.actions.reject', { defaultValue: 'Reject' })
          : t('approvals.actions.reopen', { defaultValue: 'Reopen' })
      }
      cancelText={t('common.cancel', { defaultValue: 'Cancel' })}
      okButtonProps={{ danger: reject, disabled: !reason.trim(), loading: busy }}
      onOk={() => onConfirm(reason.trim())}
      onCancel={onCancel}
    >
      <Typography.Paragraph type="secondary">
        {reject
          ? t('approvals.reason.rejectHint', {
              defaultValue: 'The member sees this reason and can correct the week.',
            })
          : t('approvals.reason.reopenHint', {
              defaultValue: 'The week goes back to open so the member can edit it.',
            })}
      </Typography.Paragraph>
      <label htmlFor="approval-reason">
        {t('approvals.reason.label', { defaultValue: 'Reason (required)' })}
      </label>
      <Input.TextArea
        id="approval-reason"
        rows={3}
        maxLength={2000}
        value={reason}
        onChange={event => setReason(event.target.value)}
        required
        autoFocus
      />
    </Modal>
  );
};
