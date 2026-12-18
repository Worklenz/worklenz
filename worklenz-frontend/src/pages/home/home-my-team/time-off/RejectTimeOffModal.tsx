import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input, Modal, Typography, message } from '@/shared/antd-imports';
import { TimeOffEntry, useRejectTimeOffMutation } from '@/api/schedule/scheduleApi';

export const NOTE_MAX = 500;

interface Props {
  entry: TimeOffEntry | null;
  onClose: () => void;
}

/** Rejecting needs a note: it is what tells the requester why. */
const RejectTimeOffModal: React.FC<Props> = ({ entry, onClose }) => {
  const { t } = useTranslation('home');
  const [note, setNote] = useState('');
  const [rejectTimeOff, { isLoading }] = useRejectTimeOffMutation();

  useEffect(() => {
    if (entry) setNote('');
  }, [entry]);

  const trimmed = note.trim();

  const submit = async () => {
    if (!entry || !trimmed) return;
    try {
      await rejectTimeOff({ id: entry.id, note: trimmed }).unwrap();
      message.success(t('myTeam.timeOff.rejected', { defaultValue: 'Time off rejected' }));
      onClose();
    } catch (error) {
      message.error(
        (error as { data?: { message?: string } })?.data?.message ||
          t('myTeam.timeOff.rejectError', { defaultValue: 'Could not reject this request' })
      );
    }
  };

  return (
    <Modal
      open={!!entry}
      title={t('myTeam.timeOff.rejectTitle', {
        name: entry?.member_name ?? '',
        defaultValue: 'Reject time off for {{name}}',
      })}
      okText={t('myTeam.timeOff.reject', { defaultValue: 'Reject' })}
      okButtonProps={{ danger: true, disabled: !trimmed, loading: isLoading }}
      cancelText={t('myTeam.timeOff.back', { defaultValue: 'Back' })}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        {t('myTeam.timeOff.rejectHint', {
          defaultValue: 'Tell them why. They will see this note.',
        })}
      </Typography.Paragraph>
      <Input.TextArea
        value={note}
        onChange={event => setNote(event.target.value)}
        maxLength={NOTE_MAX}
        showCount
        rows={4}
        aria-label={t('myTeam.timeOff.note', { defaultValue: 'Note' })}
      />
    </Modal>
  );
};

export default RejectTimeOffModal;
