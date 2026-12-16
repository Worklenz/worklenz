import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Input, Modal, Spin, message } from '@/shared/antd-imports';
import {
  TimeOffEntry,
  useApproveTimeOffMutation,
  useLazyFetchTimeOffAffectedTasksQuery,
} from '@/api/schedule/scheduleApi';
import { NOTE_MAX } from './RejectTimeOffModal';

interface Props {
  entry: TimeOffEntry | null;
  onClose: () => void;
}

/**
 * Approves a request. The tasks the member has in those days are not changed here: the modal says
 * how many there are, and approving leaves them as they are.
 */
const ApproveTimeOffModal: React.FC<Props> = ({ entry, onClose }) => {
  const { t } = useTranslation('home');
  const [note, setNote] = useState('');
  const [approveTimeOff, { isLoading }] = useApproveTimeOffMutation();
  const [loadAffected, { data, isFetching, isError }] = useLazyFetchTimeOffAffectedTasksQuery();

  useEffect(() => {
    if (!entry) return;
    setNote('');
    void loadAffected(entry.id);
  }, [entry, loadAffected]);

  const taskCount = data?.body?.summary?.tasks_count ?? 0;

  const submit = async () => {
    if (!entry) return;
    try {
      await approveTimeOff({ id: entry.id, note: note.trim() || undefined }).unwrap();
      message.success(t('myTeam.timeOff.approved', { defaultValue: 'Time off approved' }));
      onClose();
    } catch (error) {
      message.error(
        (error as { data?: { message?: string } })?.data?.message ||
          t('myTeam.timeOff.approveError', { defaultValue: 'Could not approve this request' })
      );
    }
  };

  return (
    <Modal
      open={!!entry}
      title={t('myTeam.timeOff.approveTitle', {
        name: entry?.member_name ?? '',
        defaultValue: 'Approve time off for {{name}}',
      })}
      okText={t('myTeam.timeOff.approve', { defaultValue: 'Approve' })}
      okButtonProps={{ loading: isLoading, disabled: isFetching }}
      cancelText={t('myTeam.timeOff.back', { defaultValue: 'Back' })}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      {isFetching ? (
        <Spin />
      ) : isError ? (
        <Alert
          type="warning"
          showIcon
          message={t('myTeam.timeOff.affectedUnknown', {
            defaultValue: 'Could not check which tasks overlap. You can still approve.',
          })}
          style={{ marginBottom: 12 }}
        />
      ) : taskCount > 0 ? (
        <Alert
          type="warning"
          showIcon
          message={t('myTeam.timeOff.affectedTasks', {
            count: taskCount,
            defaultValue: '{{count}} task(s) overlap these days. Approving leaves them as they are.',
          })}
          style={{ marginBottom: 12 }}
        />
      ) : (
        <Alert
          type="success"
          showIcon
          message={t('myTeam.timeOff.noAffectedTasks', {
            defaultValue: 'No tasks are affected.',
          })}
          style={{ marginBottom: 12 }}
        />
      )}
      <Input.TextArea
        value={note}
        onChange={event => setNote(event.target.value)}
        maxLength={NOTE_MAX}
        showCount
        rows={3}
        placeholder={t('myTeam.timeOff.noteOptional', { defaultValue: 'Note (optional)' })}
        aria-label={t('myTeam.timeOff.note', { defaultValue: 'Note' })}
      />
    </Modal>
  );
};

export default ApproveTimeOffModal;
