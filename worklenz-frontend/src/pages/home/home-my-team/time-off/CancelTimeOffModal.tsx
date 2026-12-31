import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Checkbox, Flex, Input, Modal, Spin, Typography, message } from '@/shared/antd-imports';
import {
  TimeOffEntry,
  useCancelTimeOffMutation,
  useFetchTimeOffCancelPreviewQuery,
} from '@/api/schedule/scheduleApi';
import { NOTE_MAX } from './RejectTimeOffModal';

interface Props {
  entry: TimeOffEntry | null;
  /** Owner/Admin cancelling an approved leave sees the members a reassign added. */
  isApprover: boolean;
  onClose: () => void;
}

/**
 * Cancels a time off. For an approved leave, lists the members a partial reassign added to tasks:
 * the ones without logged time are checked and are taken off the task; the others stay.
 */
const CancelTimeOffModal: React.FC<Props> = ({ entry, isApprover, onClose }) => {
  const { t } = useTranslation('home');
  const needsPreview = !!entry && isApprover && (entry.status ?? 'approved') === 'approved';
  const { data, isFetching, isError, refetch } = useFetchTimeOffCancelPreviewQuery(entry?.id ?? '', { skip: !needsPreview });
  const [cancelTimeOff, { isLoading }] = useCancelTimeOffMutation();
  const [note, setNote] = useState('');
  const [checked, setChecked] = useState<string[]>([]);

  // Without the preview we cannot tell which covering members would be left on their tasks,
  // so the approver must not be able to confirm.
  const previewMissing = needsPreview && (isFetching || isError || !data?.body);

  const added = (needsPreview && data?.body?.added_members) || [];

  useEffect(() => {
    setNote('');
  }, [entry]);

  useEffect(() => {
    setChecked(added.filter(row => row.remove_by_default).map(row => row.task_id));
    // `added` is a new array each render; the preview data is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const submit = async () => {
    if (!entry || previewMissing) return;
    try {
      const result = await cancelTimeOff({
        id: entry.id,
        note: note.trim() || undefined,
        remove_added_member_task_ids: needsPreview ? checked : undefined,
      }).unwrap();
      if (!result?.done) {
        message.error(
          result?.message ||
            t('myTeam.timeOff.cancelError', { defaultValue: 'Could not cancel this time off' })
        );
        return;
      }
      const kept = result.body?.kept_members?.length ?? 0;
      message.success(t('myTeam.timeOff.cancelled', { defaultValue: 'Time off cancelled' }));
      if (kept) {
        message.warning(
          t('myTeam.timeOff.keptMembers', {
            count: kept,
            defaultValue: '{{count}} member(s) stay on their task because they logged time on it.',
          })
        );
      }
      onClose();
    } catch (error) {
      message.error(
        (error as { data?: { message?: string } })?.data?.message ||
          t('myTeam.timeOff.cancelError', { defaultValue: 'Could not cancel this time off' })
      );
    }
  };

  return (
    <Modal
      open={!!entry}
      title={t('myTeam.timeOff.cancelTitle', { defaultValue: 'Cancel this time off?' })}
      okText={t('myTeam.timeOff.cancelConfirm', { defaultValue: 'Cancel time off' })}
      okButtonProps={{ danger: true, loading: isLoading, disabled: previewMissing }}
      cancelText={t('myTeam.timeOff.back', { defaultValue: 'Back' })}
      onOk={submit}
      onCancel={onClose}
      destroyOnHidden
    >
      {needsPreview && isFetching ? (
        <Spin />
      ) : (
        <Flex vertical gap={12}>
          {needsPreview && isError && (
            <Alert
              type="error"
              showIcon
              message={t('myTeam.timeOff.previewError', {
                defaultValue: 'Could not load the members added to cover this leave, so it cannot be cancelled yet.',
              })}
              action={
                <Button size="small" onClick={() => refetch()}>
                  {t('myTeam.timeOff.retry', { defaultValue: 'Retry' })}
                </Button>
              }
            />
          )}
          {added.length > 0 && (
            <>
              <Typography.Text>
                {t('myTeam.timeOff.addedMembersHint', {
                  defaultValue:
                    'These members were added to tasks to cover this leave. Take them off again?',
                })}
              </Typography.Text>
              {added.map(row => (
                <div key={row.task_id}>
                  <Checkbox
                    checked={checked.includes(row.task_id)}
                    disabled={row.has_logged_time}
                    onChange={event =>
                      setChecked(current =>
                        event.target.checked
                          ? [...current, row.task_id]
                          : current.filter(id => id !== row.task_id)
                      )
                    }
                  >
                    {row.member_name} · {row.task_name}
                  </Checkbox>
                  {row.has_logged_time && (
                    <Alert
                      type="warning"
                      showIcon
                      style={{ marginTop: 4 }}
                      message={t('myTeam.timeOff.loggedTimeStays', {
                        name: row.member_name,
                        defaultValue: '{{name}} has logged time, so they stay on this task. The split will change.',
                      })}
                    />
                  )}
                </div>
              ))}
            </>
          )}
          {isApprover && (
            <Input.TextArea
              value={note}
              onChange={event => setNote(event.target.value)}
              maxLength={NOTE_MAX}
              showCount
              rows={2}
              placeholder={t('myTeam.timeOff.noteOptional', { defaultValue: 'Note (optional)' })}
              aria-label={t('myTeam.timeOff.note', { defaultValue: 'Note' })}
            />
          )}
        </Flex>
      )}
    </Modal>
  );
};

export default CancelTimeOffModal;
