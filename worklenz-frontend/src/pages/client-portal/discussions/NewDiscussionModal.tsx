import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EyeOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Modal, Select, message, theme } from '@/shared/antd-imports';
import { getPortalErrorMessage } from '@/api/client-portal/portal-api-utils';
import {
  useGetClientThreadOptionsQuery,
  useGetDiscussionTargetsQuery,
  useGetThreadOptionsQuery,
  useStartThreadMutation,
} from '@/api/client-portal/portal-workflow-api';
import { useDebouncedValue } from '@/components/client-portal/v2';
import type { Thread, ThreadContextType } from '@/types/client-portal/v2';
import { AttachButton, AttachmentChips } from './AttachmentPicker';
import { RichMessageEditor, type RichMessageChange } from './RichMessageEditor';
import { useMessageAttachments } from './useMessageAttachments';
import { decodeHtmlEntities } from '@/utils/html-entities';

const MAX_MESSAGE_LENGTH = 4000;
const SHORT_AUDIENCE_LIMIT = 5;

interface NewDiscussionModalProps {
  /** Fixed when started from a project's own Discussions tab. */
  projectId?: string;
  /** The client this is for. Without a fixed project it limits the choices to that client. */
  organizationId?: string;
  /** Limits the project choice further, e.g. to the projects one client user can open. */
  restrictToProjectIds?: string[];
  /** Client users to notify from the start (started from a client user). */
  initialRecipientIds?: string[];
  onClose: () => void;
  onCreated: (thread: Thread) => void;
}

const GENERAL_TOPIC = 'project:';
const clientTargetKey = (clientId: string) => `client:${clientId}`;
const projectTargetKey = (projectId: string) => `project:${projectId}`;

/**
 * Starts a client-visible discussion. When opened for a client (or from Home > Inbox),
 * offers the client's General conversation (when permitted) alongside portal projects the
 * caller may use. Opening from a project keeps project-only behaviour.
 */
export const NewDiscussionModal = ({
  projectId,
  organizationId,
  restrictToProjectIds,
  initialRecipientIds,
  onClose,
  onCreated,
}: NewDiscussionModalProps) => {
  const { t } = useTranslation('client-portal-v2-discussions');
  const { t: tShared } = useTranslation('client-portal-v2');
  const { token } = theme.useToken();

  const [selectedTarget, setSelectedTarget] = useState<string | undefined>(
    projectId ? projectTargetKey(projectId) : undefined
  );
  // The project's client when it was chosen. The server refuses the message if the project has moved since.
  const [intendedClientId, setIntendedClientId] = useState<string | undefined>(organizationId);
  const [context, setContext] = useState(GENERAL_TOPIC);
  const [targetSearch, setTargetSearch] = useState('');
  const debouncedSearch = useDebouncedValue(targetSearch);
  const [draft, setDraft] = useState<RichMessageChange>({ html: '', text: '', mentionIds: [] });
  const [notifyIds, setNotifyIds] = useState<string[]>(initialRecipientIds ?? []);

  const isClientGeneral = Boolean(selectedTarget?.startsWith('client:'));
  const selectedProjectId = selectedTarget?.startsWith('project:')
    ? selectedTarget.slice('project:'.length)
    : undefined;
  const selectedGeneralClientId = selectedTarget?.startsWith('client:')
    ? selectedTarget.slice('client:'.length)
    : undefined;
  const effectiveClientId = selectedGeneralClientId ?? intendedClientId ?? organizationId;

  const attachments = useMessageAttachments(isClientGeneral ? undefined : selectedProjectId);
  const hasText = draft.text.trim().length > 0;
  // The first message can be only files on project threads, but not while one is still uploading.
  const canSend = (hasText || (!isClientGeneral && attachments.fileIds.length > 0)) && !attachments.isUploading;
  const isTooLong = draft.text.length > MAX_MESSAGE_LENGTH;

  const targetsQuery = useGetDiscussionTargetsQuery(
    organizationId ? { client_id: organizationId } : { search: debouncedSearch.trim() || undefined },
    { skip: Boolean(projectId) }
  );
  const projectOptionsQuery = useGetThreadOptionsQuery(selectedProjectId ?? '', {
    skip: !selectedProjectId || isClientGeneral,
  });
  const clientOptionsQuery = useGetClientThreadOptionsQuery(effectiveClientId ?? '', {
    skip: !isClientGeneral || !effectiveClientId,
  });
  const optionsQuery = isClientGeneral ? clientOptionsQuery : projectOptionsQuery;
  const [startThread, { isLoading }] = useStartThreadMutation();

  const targetClients = useMemo(
    () => targetsQuery.data?.body?.clients ?? [],
    [targetsQuery.data]
  );

  const scopedClientTarget = useMemo(
    () => (organizationId ? targetClients.find(client => client.id === organizationId) : undefined),
    [organizationId, targetClients]
  );

  const generalLabel = t('new.generalConversation', { defaultValue: 'General conversation' });

  // Build dropdown options for either single-client mode or multi-client grouped mode.
  const singleClientOptions = useMemo(() => {
    if (!organizationId || !scopedClientTarget) return [];
    const items: Array<{ value: string; label: string }> = [];
    if (scopedClientTarget.can_message_general) {
      items.push({ value: clientTargetKey(scopedClientTarget.id), label: generalLabel });
    }
    for (const project of scopedClientTarget.projects) {
      if (restrictToProjectIds && !restrictToProjectIds.includes(project.id)) continue;
      items.push({
        value: projectTargetKey(project.id),
        label: decodeHtmlEntities(project.name),
      });
    }
    return items;
  }, [organizationId, scopedClientTarget, restrictToProjectIds, generalLabel]);

  const multiClientOptions = useMemo(() => {
    if (organizationId) return [];
    return targetClients
      .map(client => {
        const clientName = decodeHtmlEntities(client.name);
        const options: Array<{ value: string; label: string; displayLabel: string }> = [];
        if (client.can_message_general) {
          options.push({
            value: clientTargetKey(client.id),
            label: generalLabel,
            displayLabel: `${clientName} · ${generalLabel}`,
          });
        }
        for (const project of client.projects) {
          if (restrictToProjectIds && !restrictToProjectIds.includes(project.id)) continue;
          const projectName = decodeHtmlEntities(project.name);
          options.push({
            value: projectTargetKey(project.id),
            label: projectName,
            displayLabel: `${clientName} · ${projectName}`,
          });
        }
        return { label: clientName, options };
      })
      .filter(group => group.options.length > 0);
  }, [organizationId, targetClients, restrictToProjectIds, generalLabel]);

  const hasAnyTarget = Boolean(projectId)
    || (organizationId ? singleClientOptions.length > 0 : multiClientOptions.length > 0);

  const findClientIdForProject = useCallback(
    (pid: string): string | undefined => {
      for (const client of targetClients) {
        if (client.projects.some(project => project.id === pid)) return client.id;
      }
      return undefined;
    },
    [targetClients]
  );

  const chooseTarget = useCallback(
    (value: string) => {
      setSelectedTarget(value);
      setContext(GENERAL_TOPIC);
      if (value.startsWith('client:')) {
        setIntendedClientId(value.slice('client:'.length));
        return;
      }
      const pid = value.slice('project:'.length);
      setIntendedClientId(organizationId ?? findClientIdForProject(pid));
    },
    [organizationId, findClientIdForProject]
  );

  // Default selection:
  // - Client with no portal projects (and General allowed) -> General conversation.
  // - Client (or single-client list) with exactly one eligible project -> that project.
  useEffect(() => {
    if (projectId || selectedTarget) return;
    if (organizationId && scopedClientTarget) {
      const eligibleProjects = scopedClientTarget.projects.filter(
        project => !restrictToProjectIds || restrictToProjectIds.includes(project.id)
      );
      if (eligibleProjects.length === 0 && scopedClientTarget.can_message_general) {
        chooseTarget(clientTargetKey(scopedClientTarget.id));
      } else if (eligibleProjects.length === 1) {
        chooseTarget(projectTargetKey(eligibleProjects[0].id));
      }
      return;
    }
    if (!organizationId && multiClientOptions.length === 1 && multiClientOptions[0].options.length === 1) {
      chooseTarget(multiClientOptions[0].options[0].value);
    }
  }, [projectId, selectedTarget, organizationId, scopedClientTarget, restrictToProjectIds, multiClientOptions, chooseTarget]);

  const contextOptions = projectOptionsQuery.data?.body?.context;

  // Active client users on the chosen project or client: who can be notified. `currentData`, because `data` still
  // holds the previous target's people while the next one loads.
  const audience = optionsQuery.currentData?.body?.mentions;
  const contactOptions = useMemo(
    () => (audience ?? []).map(user => ({ value: user.id, label: user.name })),
    [audience]
  );
  // Someone chosen earlier who is not in the selected audience is dropped, not sent.
  const notifyValue = notifyIds.filter(id => contactOptions.some(option => option.value === id));
  // Sending no recipients notifies everyone, so wait until it is known whether the chosen people are in the audience.
  const isAwaitingRecipients = Boolean(selectedTarget) && notifyIds.length > 0 && !audience;

  const audienceLine = useMemo(() => {
    if (!isClientGeneral) return null;
    if (contactOptions.length > 0 && contactOptions.length <= SHORT_AUDIENCE_LIMIT) {
      return t('new.generalAudienceNames', {
        names: contactOptions.map(user => user.label.split(' ')[0]).join(', '),
        defaultValue: 'Everyone with portal access at this client can read this ({{names}}).',
      });
    }
    return t('new.generalAudience', {
      defaultValue: 'Everyone with portal access at this client can read this.',
    });
  }, [isClientGeneral, contactOptions, t]);

  const submit = async () => {
    if (!selectedTarget || !canSend || isTooLong || isAwaitingRecipients) return;
    try {
      const result = isClientGeneral
        ? await startThread({
            organization_id: effectiveClientId,
            context: { type: 'client', ref_id: null },
            message: draft.html,
            ...(notifyValue.length > 0 ? { notify_contact_ids: notifyValue } : {}),
          }).unwrap()
        : await startThread({
            project_id: selectedProjectId,
            ...(intendedClientId ? { organization_id: intendedClientId } : {}),
            context: (() => {
              const [type, refId] = context.split(':') as [ThreadContextType, string];
              return { type, ref_id: type === 'project' ? null : refId };
            })(),
            message: draft.html,
            ...(attachments.fileIds.length > 0 ? { attachment_file_ids: attachments.fileIds } : {}),
            ...(notifyValue.length > 0 ? { notify_contact_ids: notifyValue } : {}),
          }).unwrap();

      message.success(
        notifyValue.length > 0
          ? t('new.startedNotified', {
              names: contactOptions
                .filter(option => notifyValue.includes(option.value))
                .map(option => option.label)
                .join(', '),
              defaultValue: 'Discussion started. {{names}} notified.',
            })
          : isClientGeneral
            ? t('new.startedGeneral', {
                defaultValue: 'Discussion started. Everyone with portal access at this client is notified.',
              })
            : t('new.started', { defaultValue: 'Discussion started. Client users on this project are notified.' })
      );
      if (result.body) onCreated(result.body);
      onClose();
    } catch (error) {
      message.error(getPortalErrorMessage(error, t('new.failed', { defaultValue: 'The discussion could not be started.' })));
    }
  };

  const showAboutField = !isClientGeneral;
  const isTargetDisabled = Boolean(projectId);

  return (
    <Modal
      open
      title={t('new.title', { defaultValue: 'New client-visible discussion' })}
      okText={t('new.start', { defaultValue: 'Start discussion' })}
      cancelText={tShared('cancel', { defaultValue: 'Cancel' })}
      onOk={() => void submit()}
      onCancel={onClose}
      okButtonProps={{ loading: isLoading, disabled: !selectedTarget || !canSend || isTooLong || isAwaitingRecipients }}
      maskClosable={!isLoading}
      width={520}
      destroyOnHidden
    >
      {!projectId && targetsQuery.isError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('new.targetsLoadFailed', { defaultValue: 'Could not load available clients and projects.' })}
          action={
            <Button size="small" onClick={() => targetsQuery.refetch()}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      )}
      {!projectId && !targetsQuery.isLoading && !targetsQuery.isError && !hasAnyTarget && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('new.noTargets', {
            defaultValue: 'You do not have any clients or portal projects you can start a discussion with.',
          })}
        />
      )}
      {isAwaitingRecipients && optionsQuery.isError && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('new.recipientsLoadFailed', {
            defaultValue:
              'Could not load the people who can be notified. Try again before you send, so only the people you chose are notified.',
          })}
          action={
            <Button size="small" loading={optionsQuery.isFetching} onClick={() => optionsQuery.refetch()}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      )}
      <Form layout="vertical">
        <Form.Item
          label={
            projectId
              ? t('new.project', { defaultValue: 'Project' })
              : t('new.where', { defaultValue: 'Project' })
          }
          required
        >
          {projectId ? (
            <Select<string>
              disabled
              value={projectTargetKey(projectId)}
              aria-label={t('new.project', { defaultValue: 'Project' })}
              options={[{ value: projectTargetKey(projectId), label: t('new.thisProject', { defaultValue: 'This project' }) }]}
            />
          ) : organizationId ? (
            <Select<string>
              showSearch
              optionFilterProp="label"
              disabled={isTargetDisabled}
              loading={targetsQuery.isLoading}
              value={selectedTarget}
              aria-label={t('new.project', { defaultValue: 'Project' })}
              onChange={chooseTarget}
              placeholder={t('new.targetPlaceholder', { defaultValue: 'Choose General conversation or a project…' })}
              notFoundContent={t('new.noPortalProjects', { defaultValue: 'No projects have the Client Portal turned on.' })}
              options={singleClientOptions}
            />
          ) : (
            <Select<string>
              showSearch
              filterOption={false}
              optionLabelProp="displayLabel"
              loading={targetsQuery.isLoading}
              value={selectedTarget}
              aria-label={t('new.project', { defaultValue: 'Project' })}
              onSearch={setTargetSearch}
              onChange={chooseTarget}
              placeholder={t('new.targetPlaceholder', { defaultValue: 'Choose General conversation or a project…' })}
              notFoundContent={t('new.noTargetsShort', { defaultValue: 'No matching clients or projects.' })}
              options={multiClientOptions}
            />
          )}
        </Form.Item>
        {showAboutField && (
          <Form.Item
            label={t('new.about', { defaultValue: 'About' })}
            extra={t('new.aboutHint', {
              defaultValue:
                'Only Client Visible tasks and files, and approvals the client can see, can host a client-visible discussion.',
            })}
          >
            <Select<string>
              value={context}
              aria-label={t('new.about', { defaultValue: 'About' })}
              onChange={setContext}
              loading={projectOptionsQuery.isLoading}
              disabled={!selectedProjectId}
              options={[
                { value: GENERAL_TOPIC, label: t('new.general', { defaultValue: 'The project in general' }) },
                ...(contextOptions?.tasks ?? []).map(item => ({
                  value: `task:${item.id}`,
                  label: t('new.task', { label: item.label, defaultValue: 'Task: {{label}}' }),
                })),
                ...(contextOptions?.files ?? []).map(item => ({
                  value: `file:${item.id}`,
                  label: t('new.file', { label: item.label, defaultValue: 'File: {{label}}' }),
                })),
                ...(contextOptions?.approvals ?? []).map(item => ({
                  value: `approval:${item.id}`,
                  label: t('new.approval', { label: item.label, defaultValue: 'Approval: {{label}}' }),
                })),
              ]}
            />
          </Form.Item>
        )}
        <Form.Item
          label={t('new.notify', { defaultValue: 'Notify' })}
          extra={
            isClientGeneral
              ? t('new.notifyHintGeneral', {
                  defaultValue:
                    'Everyone with portal access at this client can read this. Only the people you choose here are notified.',
                })
              : t('new.notifyHint', {
                  defaultValue:
                    'Everyone on the project can read this discussion. Only the people you choose here are notified.',
                })
          }
        >
          <Select<string[]>
            mode="multiple"
            allowClear
            showSearch
            optionFilterProp="label"
            value={notifyValue}
            onChange={setNotifyIds}
            loading={optionsQuery.isFetching}
            disabled={!selectedTarget}
            options={contactOptions}
            maxTagCount="responsive"
            aria-label={t('new.notify', { defaultValue: 'Notify' })}
            placeholder={
              isAwaitingRecipients
                ? undefined
                : isClientGeneral
                  ? t('new.notifyPlaceholderGeneral', { defaultValue: 'Everyone with portal access' })
                  : t('new.notifyPlaceholder', { defaultValue: 'Everyone on this project' })
            }
            notFoundContent={
              isClientGeneral
                ? t('new.noClientUsersGeneral', { defaultValue: 'No active portal users at this client.' })
                : t('new.noClientUsers', { defaultValue: 'No active client users on this project.' })
            }
          />
        </Form.Item>
        {audienceLine && (
          <div
            role="note"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginBottom: 12,
              fontSize: 12,
              color: token.colorTextSecondary,
            }}
          >
            <EyeOutlined aria-hidden />
            <span>{audienceLine}</span>
          </div>
        )}
        <Form.Item
          label={t('new.firstMessage', { defaultValue: 'First message (visible to the client)' })}
          required
          validateStatus={isTooLong ? 'error' : undefined}
          help={
            isTooLong
              ? t('composer.tooLong', {
                  max: MAX_MESSAGE_LENGTH,
                  defaultValue: 'A message can be at most {{max}} characters.',
                })
              : undefined
          }
        >
          <RichMessageEditor
            value={draft.html}
            onChange={setDraft}
            placeholder={t('new.firstMessagePlaceholder', { defaultValue: 'Write your message…' })}
            ariaLabel={t('new.firstMessage', { defaultValue: 'First message (visible to the client)' })}
          />
          {isClientGeneral ? (
            <div role="note" style={{ marginTop: 6, fontSize: 12, color: token.colorTextTertiary }}>
              {t('new.generalNoAttachments', {
                defaultValue: 'Files can only be attached to project discussions.',
              })}
            </div>
          ) : (
            <>
              <div style={{ marginTop: 6 }}>
                <AttachButton controller={attachments} disabled={!selectedProjectId || isLoading} />
              </div>
              <AttachmentChips controller={attachments} />
            </>
          )}
        </Form.Item>
      </Form>
    </Modal>
  );
};
