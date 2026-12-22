import {
  Alert,
  Button,
  DatePicker,
  Flex,
  Input,
  Modal,
  Popconfirm,
  Select,
  Spin,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import { CopyOutlined, GlobalOutlined, LockOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { teamDocumentsApiService } from '@/api/projects/docs/team-documents.api.service';
import { IServerResponse } from '@/types/common.types';
import { DocumentSharePermission, IDocumentShare } from '@/types/project/project-documents.types';

interface DocsShareModalProps {
  documentId: string;
  projectId: string | null;
  projectName?: string | null;
  open: boolean;
  onClose: () => void;
  onSharedChange: (shared: boolean) => void;
  onShareUpdated?: (share: IDocumentShare) => void;
  onShareLinkCopied?: () => void;
}

export const publicDocumentUrl = (token: string) => `${window.location.origin}/docs/share/${token}`;

export const DocsShareModal = ({
  documentId,
  projectId,
  projectName,
  open,
  onClose,
  onSharedChange,
  onShareUpdated,
  onShareLinkCopied,
}: DocsShareModalProps) => {
  const { t } = useTranslation('project-view-docs');
  const { token } = theme.useToken();
  const [share, setShare] = useState<IDocumentShare | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const onSharedChangeRef = useRef(onSharedChange);
  onSharedChangeRef.current = onSharedChange;
  const onShareUpdatedRef = useRef(onShareUpdated);
  onShareUpdatedRef.current = onShareUpdated;
  const onShareLinkCopiedRef = useRef(onShareLinkCopied);
  onShareLinkCopiedRef.current = onShareLinkCopied;
  /** Only the newest load or update may change what the modal shows. */
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const request = ++requestRef.current;
    setFailed(false);
    setSaving(false);
    setShare(null);
    try {
      const response = await teamDocumentsApiService.getShare(documentId);
      if (request !== requestRef.current) return;
      if (!response.done) throw new Error('Share settings unavailable');
      setShare(response.body);
    } catch {
      if (request === requestRef.current) setFailed(true);
    }
  }, [documentId]);

  useEffect(() => {
    if (open) void load();
    // Closing the modal discards any response still on its way.
    else requestRef.current += 1;
  }, [open, load]);

  const apply = async (change: () => Promise<IServerResponse<IDocumentShare>>) => {
    const request = ++requestRef.current;
    setSaving(true);
    try {
      const response = await change();
      if (!response.done) throw new Error('Share update failed');
      // The page's shared flag follows the server even if the modal has moved on.
      onSharedChangeRef.current(response.body.enabled);
      onShareUpdatedRef.current?.(response.body);
      if (request === requestRef.current) setShare(response.body);
    } catch {
      if (request === requestRef.current) {
        message.error(t('shareFailed', { defaultValue: "Couldn't update sharing. Try again." }));
      }
    } finally {
      if (request === requestRef.current) setSaving(false);
    }
  };

  const update = (body: { enabled: boolean; permission?: DocumentSharePermission; expires_at?: string | null }) =>
    apply(() => teamDocumentsApiService.updateShare(documentId, body));

  const link = share?.token ? publicDocumentUrl(share.token) : '';

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      onShareLinkCopiedRef.current?.();
      message.success(t('linkCopied', { defaultValue: 'Link copied' }));
    } catch {
      message.error(t('linkCopyFailed', { defaultValue: 'Could not copy. Select the address to copy it.' }));
    }
  };

  const accessLabel = t('generalAccess', { defaultValue: 'General access' });
  const roleLabel = t('linkRole', { defaultValue: 'People with the link can' });
  const expiryLabel = t('linkExpiry', { defaultValue: 'Link expires' });

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={null}
      destroyOnHidden
      title={t('shareTitle', { defaultValue: 'Share page' })}
    >
      {failed ? (
        <Alert
          type="error"
          showIcon
          message={t('shareLoadFailed', { defaultValue: "Couldn't load sharing settings" })}
          action={
            <Button size="small" onClick={() => void load()}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          }
        />
      ) : !share ? (
        <Flex justify="center" className="py-6">
          <Spin />
        </Flex>
      ) : (
        <Flex vertical gap={16}>
          <label>
            <Typography.Text strong>{accessLabel}</Typography.Text>
            <Select
              className="mt-1 w-full"
              aria-label={accessLabel}
              disabled={saving}
              value={share.enabled ? 'link' : 'restricted'}
              onChange={value => void update({ enabled: value === 'link' })}
              options={[
                {
                  value: 'restricted',
                  label: (
                    <Flex align="center" gap={8}>
                      <LockOutlined aria-hidden="true" style={{ color: token.colorTextSecondary }} />
                      <span>{t('accessRestricted', { defaultValue: 'Restricted' })}</span>
                    </Flex>
                  ),
                },
                {
                  value: 'link',
                  label: (
                    <Flex align="center" gap={8}>
                      <GlobalOutlined aria-hidden="true" style={{ color: token.colorTextSecondary }} />
                      <span>{t('accessAnyone', { defaultValue: 'Anyone with the link' })}</span>
                    </Flex>
                  ),
                },
              ]}
            />
            <Typography.Text type="secondary" className="mt-1.5 block text-xs">
              {share.enabled
                ? t('accessAnyoneHelp', {
                    defaultValue: 'No sign-in needed. Names of mentioned people and tasks stay hidden. Subpages are not included.',
                  })
                : projectId === null
                  ? t('accessRestrictedTeamHelp', {
                      defaultValue:
                        'Public link is off. Everyone on your team (except guests) can view this page, and members with edit access can edit it. Connect it to a project to limit access.',
                    })
                  : projectName
                    ? t('accessRestrictedNamedProjectHelp', {
                        projectName,
                        defaultValue:
                          'Public link is off. Only people with access to {{projectName}} (except guests) can view this page, and members with edit access can edit it.',
                      })
                    : t('accessRestrictedProjectHelp', {
                        defaultValue:
                          'Public link is off. Only people with access to this project (except guests) can view this page, and members with edit access can edit it.',
                      })}
            </Typography.Text>
          </label>
          {share.enabled ? (
            <>
              <label>
                <Typography.Text strong>{roleLabel}</Typography.Text>
                <Select
                  className="mt-1 w-full"
                  aria-label={roleLabel}
                  disabled={saving}
                  value={share.permission}
                  onChange={permission => void update({ enabled: true, permission })}
                  options={[
                    { value: 'view', label: t('roleViewer', { defaultValue: 'View' }) },
                    { value: 'edit', label: t('roleEditor', { defaultValue: 'Edit' }) },
                  ]}
                />
              </label>
              {share.permission === 'edit' ? (
                <Alert
                  type="warning"
                  showIcon
                  message={t('editLinkWarning', { defaultValue: 'Anyone with the link can change this page without signing in.' })}
                />
              ) : null}
              <label>
                <Typography.Text strong>{expiryLabel}</Typography.Text>
                <DatePicker
                  className="mt-1 w-full"
                  aria-label={expiryLabel}
                  disabled={saving}
                  placeholder={t('neverExpires', { defaultValue: 'Never' })}
                  value={share.expires_at ? dayjs(share.expires_at) : null}
                  disabledDate={date => date.endOf('day').isBefore(dayjs())}
                  onChange={date => void update({ enabled: true, expires_at: date ? date.endOf('day').toISOString() : null })}
                />
              </label>
              <Flex gap={8}>
                <Input
                  readOnly
                  value={link}
                  aria-label={t('publicLink', { defaultValue: 'Public link' })}
                  onFocus={event => event.target.select()}
                />
                <Button type="primary" icon={<CopyOutlined />} onClick={() => void copy()}>
                  {t('copyLink', { defaultValue: 'Copy link' })}
                </Button>
              </Flex>
              <Popconfirm
                title={t('regenerateConfirm', { defaultValue: 'Create a new link?' })}
                description={t('regenerateDescription', { defaultValue: 'The current link stops working immediately.' })}
                okText={t('regenerate', { defaultValue: 'New link' })}
                cancelText={t('cancel', { defaultValue: 'Cancel' })}
                onConfirm={() => apply(() => teamDocumentsApiService.regenerateShare(documentId))}
              >
                <Button type="link" className="self-start !px-0" disabled={saving}>
                  {t('regenerate', { defaultValue: 'New link' })}
                </Button>
              </Popconfirm>
            </>
          ) : null}
        </Flex>
      )}
    </Modal>
  );
};
