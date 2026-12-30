import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, DatePicker, Form, Input, Modal, Select, dayjs, message } from '@/shared/antd-imports';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import { useGetApprovalOptionsQuery, useUpdateApprovalMutation } from '@/api/client-portal/portal-workflow-api';
import type { Approval, UpdateApprovalRequest } from '@/types/client-portal/v2';
import { decodeHtmlEntities } from '@/utils/html-entities';
import { buildApproverOptions } from './approverOptions';
import { RichTextField } from '../shared/rich-text/RichTextField';

interface EditApprovalModalProps {
  approval: Approval;
  onClose: () => void;
}

/**
 * Edit a request the client has not reacted to yet. The project and the linked item are fixed, because
 * the client is approving that exact item; everything else can change.
 */
export const EditApprovalModal = ({ approval, onClose }: EditApprovalModalProps) => {
  const { t } = useTranslation('client-portal-v2-approvals');
  const { t: tShared } = useTranslation('client-portal-v2');
  const isFreeform = approval.linked_item.type === 'freeform';

  const [title, setTitle] = useState(decodeHtmlEntities(approval.title));
  const [approverIds, setApproverIds] = useState<string[]>(
    approval.approvers?.length ? approval.approvers.map(approver => approver.id) : approval.approver_id ? [approval.approver_id] : []
  );
  const [instructions, setInstructions] = useState(approval.instructions ?? '');
  const [dueDate, setDueDate] = useState(approval.due_date ?? '');
  const [requiresEmailCode, setRequiresEmailCode] = useState(approval.requires_email_code);
  const emailCodeLocked = approval.requires_email_code && approval.status !== 'draft';
  const [freeformName, setFreeformName] = useState(decodeHtmlEntities(approval.linked_item.name));
  const [freeformDescription, setFreeformDescription] = useState(approval.linked_item.description ?? '');

  const optionsQuery = useGetApprovalOptionsQuery(approval.project_id);
  const [updateApproval, { isLoading }] = useUpdateApprovalMutation();
  const approvers = optionsQuery.data?.body?.approvers ?? [];

  const isValid = title.trim() !== '' && approverIds.length > 0 && (!isFreeform || freeformName.trim() !== '');

  const save = async () => {
    if (!isValid) return;
    const body: UpdateApprovalRequest = {
      title: title.trim(),
      approver_ids: approverIds,
      instructions: instructions.trim(),
      due_date: dueDate || null,
      // Only when it was changed here: an older open form must not undo a colleague's choice.
      ...(requiresEmailCode !== approval.requires_email_code ? { requires_email_code: requiresEmailCode } : {}),
      ...(isFreeform ? { freeform: { name: freeformName.trim(), description: freeformDescription.trim() } } : {}),
    };
    try {
      await updateApproval({ approvalId: approval.id, body }).unwrap();
      message.success(t('edit.saved', { ref: approval.ref_no, defaultValue: '{{ref}} updated.' }));
      onClose();
    } catch (error) {
      message.error(getPortalErrorMessage(error, t('edit.failed', { defaultValue: 'The request could not be updated.' })));
    }
  };

  return (
    <Modal
      open
      title={t('edit.title', { ref: approval.ref_no, defaultValue: 'Edit {{ref}}' })}
      width={540}
      onCancel={isLoading ? undefined : onClose}
      maskClosable={false}
      destroyOnHidden
      footer={[
        <Button key="cancel" onClick={onClose} disabled={isLoading}>
          {tShared('cancel', { defaultValue: 'Cancel' })}
        </Button>,
        <Button key="save" type="primary" disabled={!isValid} loading={isLoading} onClick={() => void save()}>
          {t('edit.save', { defaultValue: 'Save changes' })}
        </Button>,
      ]}
    >
      <Form layout="vertical" requiredMark>
        <Form.Item label={t('create.what', { defaultValue: 'What is being approved' })} required>
          <Input
            value={title}
            maxLength={200}
            aria-label={t('create.what', { defaultValue: 'What is being approved' })}
            onChange={event => setTitle(event.target.value)}
          />
        </Form.Item>

        <Form.Item
          label={t('create.linkedItem', { defaultValue: 'Linked item' })}
          extra={
            isFreeform
              ? undefined
              : t('edit.linkedLocked', { defaultValue: 'The linked item cannot be changed. Cancel this request and create a new one to approve something else.' })
          }
        >
          {isFreeform ? (
            <>
              <Input
                style={{ marginBottom: 8 }}
                value={freeformName}
                maxLength={200}
                onChange={event => setFreeformName(event.target.value)}
                aria-label={t('create.freeformName', { defaultValue: 'Item name, e.g. Launch rollout approach' })}
              />
              <RichTextField
                value={freeformDescription}
                onChange={html => setFreeformDescription(html)}
                ariaLabel={t('create.freeformDescription', { defaultValue: 'Describe what the client is approving (optional)' })}
                maxLength={2000}
              />
            </>
          ) : (
            <Input
              disabled
              value={decodeHtmlEntities(approval.linked_item.name)}
              aria-label={t('create.linkedItem', { defaultValue: 'Linked item' })}
            />
          )}
        </Form.Item>

        <Form.Item
          label={t('create.approver', { defaultValue: 'Approvers' })}
          required
          extra={t('edit.approverHint', {
            defaultValue: 'Anyone you add is notified and gets access to the project. The first decision settles the request.',
          })}
        >
          <Select<string[], { value: string; label: string }>
            mode="multiple"
            showSearch
            optionFilterProp="label"
            loading={optionsQuery.isLoading}
            value={approverIds}
            aria-label={t('create.approver', { defaultValue: 'Approvers' })}
            onChange={setApproverIds}
            options={buildApproverOptions(t, approvers)}
          />
        </Form.Item>

        <Form.Item label={t('create.instructions', { defaultValue: 'Instructions (what the client should check)' })}>
          <RichTextField
            value={instructions}
            onChange={html => setInstructions(html)}
            ariaLabel={t('create.instructions', { defaultValue: 'Instructions (what the client should check)' })}
            maxLength={2000}
          />
        </Form.Item>
        <Form.Item label={t('create.dueDate', { defaultValue: 'Due date (optional)' })}>
          <div style={{ position: 'relative', display: 'inline-block', width: '100%', maxWidth: 220 }}>
            <DatePicker
              style={{ width: '100%' }}
              value={dueDate ? dayjs(dueDate) : null}
              onChange={date => setDueDate(date ? date.format('YYYY-MM-DD') : '')}
              placeholder={t('create.dueDatePlaceholder', { defaultValue: 'Select due date' })}
              placement="topLeft"
              getPopupContainer={trigger => trigger.parentElement || document.body}
              aria-label={t('create.dueDate', { defaultValue: 'Due date (optional)' })}
            />
          </div>
        </Form.Item>
        <Form.Item
          extra={
            emailCodeLocked
              ? t('edit.emailCodeLocked', {
                  defaultValue: 'This cannot be turned off after the request was sent. Cancel the request and create a new one instead.',
                })
              : t('create.emailCodeHint', {
                defaultValue:
                  'Someone who signed in with a shared link must first sign in with an email code to approve or ask for changes.',
              })
          }
        >
          <Checkbox checked={requiresEmailCode} disabled={emailCodeLocked} onChange={event => setRequiresEmailCode(event.target.checked)}>
            {t('create.emailCode', { defaultValue: 'Require an email code to decide' })}
          </Checkbox>
        </Form.Item>
      </Form>
    </Modal>
  );
};
