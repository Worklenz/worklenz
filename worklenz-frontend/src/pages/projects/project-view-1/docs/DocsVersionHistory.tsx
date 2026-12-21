import {
  Alert,
  Button,
  Empty,
  Flex,
  Modal,
  Spin,
  Typography,
  message,
  theme,
} from '@/shared/antd-imports';
import dayjs from 'dayjs';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { projectDocumentsApiService } from '@/api/projects/docs/project-documents.api.service';
import {
  IProjectDocument,
  IProjectDocumentVersion,
  IProjectDocumentVersionDetail,
} from '@/types/project/project-documents.types';

import { DocsDocumentEditor } from './DocsDocumentEditor';
import { docsSurfaceVars } from './docs-surface-vars';
import { MentionHandlers } from './docs-mentions';
import { mentionStore } from './mention-store';
import './docs-editor.css';

interface DocsVersionHistoryProps {
  document: IProjectDocument;
  onClose: () => void;
  onRestored: (document: IProjectDocument) => void;
}

const ignore = () => undefined;

/** Earlier states of a page: a read-only preview beside the list of who saved what, and when. */
export const DocsVersionHistory = ({ document, onClose, onRestored }: DocsVersionHistoryProps) => {
  const { t } = useTranslation('project-view-docs');
  const { token } = theme.useToken();
  const [versions, setVersions] = useState<IProjectDocumentVersion[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<IProjectDocumentVersionDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const handlersRef = useRef<MentionHandlers>({
    mentionItems: async () => [],
    applyMention: ignore,
    mentionMenu: null,
  });

  // The mention chips read one shared store, so give the page its own names back on close.
  // Not after a restore: the store then already holds the restored page's names.
  // Nor after someone else's save refreshed the store while history was open.
  const restoredRef = useRef(false);
  const previewMentionsRef = useRef(mentionStore.get());
  useEffect(() => {
    const pageMentions = mentionStore.get();
    previewMentionsRef.current = pageMentions;
    return () => {
      if (!restoredRef.current && mentionStore.get() === previewMentionsRef.current) {
        mentionStore.set(pageMentions);
      }
    };
  }, []);

  // Restore is checked against the page as it was when history opened, so a later
  // save by someone else is rejected instead of being overwritten unseen.
  const [openedAt] = useState(document.updated_at);

  useEffect(() => {
    let cancelled = false;
    void projectDocumentsApiService
      .versions(document.id)
      .then(response => {
        if (cancelled) return;
        if (!response.done) return setFailed(true);
        setVersions(response.body);
        setSelectedId(response.body[0]?.id ?? null);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [document.id]);

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    setPreview(null);
    setFailed(false);
    void projectDocumentsApiService
      .version(document.id, selectedId)
      .then(response => {
        if (cancelled) return;
        if (!response.done) return setFailed(true);
        const current = mentionStore.get();
        const merged = {
          members: { ...response.body.mentions.members, ...current.members },
          tasks: { ...response.body.mentions.tasks, ...current.tasks },
        };
        // Keep claiming the store only if nobody else has replaced it since.
        if (current === previewMentionsRef.current) previewMentionsRef.current = merged;
        mentionStore.set(merged);
        setPreview(response.body);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [document.id, selectedId]);

  const formatTime = (value: string) => dayjs(value).format('D MMM YYYY, HH:mm');
  const editorName = (version: IProjectDocumentVersion) =>
    version.is_public_edit
      ? t('publicLinkEditor', { defaultValue: 'Someone with the public link' })
      : version.edited_by_name || t('unknownEditor', { defaultValue: 'Unknown' });

  const restore = async () => {
    if (!preview) return;
    setRestoring(true);
    try {
      const response = await projectDocumentsApiService.restoreVersion(
        document.id,
        preview.id,
        openedAt
      );
      if (!response.done) throw new Error(response.message);
      message.success(t('versionRestored', { defaultValue: 'Version restored' }));
      restoredRef.current = true;
      onClose();
      onRestored(response.body);
    } catch {
      message.error(
        t('restoreFailed', {
          defaultValue: "Couldn't restore this version. Reload the page and try again.",
        })
      );
      setRestoring(false);
    }
  };

  const isCurrent = selectedId === versions?.[0]?.id;

  return (
    <Modal
      open
      width="min(1100px, 95vw)"
      title={t('versionHistory', { defaultValue: 'Version history' })}
      // Closing during a restore would hide whether it succeeded.
      onCancel={restoring ? undefined : onClose}
      closable={!restoring}
      maskClosable={!restoring}
      keyboard={!restoring}
      destroyOnHidden
      footer={[
        <Button key="close" disabled={restoring} onClick={onClose}>
          {t('close', { defaultValue: 'Close' })}
        </Button>,
        <Button
          key="restore"
          type="primary"
          loading={restoring}
          disabled={!preview || isCurrent}
          onClick={() => void restore()}
        >
          {t('restoreVersion', { defaultValue: 'Restore this version' })}
        </Button>,
      ]}
    >
      {failed ? (
        <Alert
          type="error"
          showIcon
          message={t('historyFailed', { defaultValue: "Couldn't load the version history" })}
        />
      ) : null}
      {failed && !versions ? null : versions && versions.length === 0 ? (
        <Empty
          description={t('historyEmpty', {
            defaultValue: 'No history yet. Changes made from now on appear here.',
          })}
        />
      ) : (
        <Flex gap={16} className="h-[65vh] flex-col-reverse md:flex-row">
          <div
            className="docs-prose min-h-0 min-w-0 flex-1 overflow-auto px-4"
            style={docsSurfaceVars(token)}
          >
            {preview ? (
              <>
                <Typography.Title level={3}>{preview.title}</Typography.Title>
                <DocsDocumentEditor
                  key={preview.id}
                  content={preview.content}
                  handlersRef={handlersRef}
                  onChange={ignore}
                  onActivity={ignore}
                  readOnly
                  mentionsEnabled={false}
                />
              </>
            ) : failed ? null : (
              <Flex justify="center" className="p-8">
                <Spin />
              </Flex>
            )}
          </div>
          {/* The list sits above the preview on small screens and beside it from `md`. */}
          <ul
            className="m-0 max-h-48 shrink-0 list-none overflow-auto border-0 border-b border-solid p-0 md:max-h-full md:w-72 md:border-b-0 md:border-s"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            {(versions || []).map((version, index) => (
              <li key={version.id}>
                <button
                  type="button"
                  aria-current={version.id === selectedId}
                  className="w-full cursor-pointer rounded-md border-0 px-3 py-2 text-left"
                  style={{
                    background: version.id === selectedId ? token.colorPrimaryBg : 'transparent',
                    color: token.colorText,
                  }}
                  onClick={() => setSelectedId(version.id)}
                >
                  <div className="font-medium">
                    {formatTime(version.updated_at)}
                    {index === 0 ? ` · ${t('currentVersion', { defaultValue: 'Current' })}` : ''}
                  </div>
                  <div style={{ color: token.colorTextSecondary }}>{editorName(version)}</div>
                  {version.restored_from ? (
                    <div className="text-xs" style={{ color: token.colorTextSecondary }}>
                      {t('restoredFrom', { defaultValue: 'Restored from' })}{' '}
                      {formatTime(version.restored_from)}
                    </div>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        </Flex>
      )}
    </Modal>
  );
};
