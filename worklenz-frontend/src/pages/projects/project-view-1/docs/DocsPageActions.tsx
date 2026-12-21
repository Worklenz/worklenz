import { Button, Tooltip, theme } from '@/shared/antd-imports';
import { FolderOutlined, HistoryOutlined, ShareAltOutlined } from '@ant-design/icons';
import type { MenuProps } from 'antd';
import { Fragment, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { IProjectDocument, IProjectDocumentSummary } from '@/types/project/project-documents.types';

import { DocsMoveModal } from './DocsMoveModal';
import { DocsShareModal } from './DocsShareModal';

// Loaded on demand: it brings its own copy of the editor for the preview.
const DocsVersionHistory = lazy(() =>
  import('./DocsVersionHistory').then(module => ({ default: module.DocsVersionHistory }))
);

interface UseDocsPageActionsOptions {
  document: IProjectDocument | null;
  pages: IProjectDocumentSummary[];
  projectName?: string | null;
  beforeMove: () => Promise<boolean>;
  onMoved: (document: IProjectDocument, movedIds: string[]) => void;
  onSharedChange: (documentId: string, shared: boolean) => void;
  onRestored: (document: IProjectDocument) => void;
}

export const countSubpages = (pages: IProjectDocumentSummary[], id: string): number =>
  pages
    .filter(page => page.parent_id === id)
    .reduce((total, child) => total + 1 + countSubpages(pages, child.id), 0);

/**
 * Coordinates page header actions across both layout slots:
 * project context chip next to breadcrumbs, Share button in the toolbar,
 * Version history inside the overflow menu, and the backing modals.
 */
export const useDocsPageActions = ({
  document,
  pages,
  projectName,
  beforeMove,
  onMoved,
  onSharedChange,
  onRestored,
}: UseDocsPageActionsOptions) => {
  const { t } = useTranslation('project-view-docs');
  const { token } = theme.useToken();
  const [moveOpen, setMoveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const documentId = document?.id ?? null;
  const documentIdRef = useRef(documentId);
  documentIdRef.current = documentId;

  useEffect(() => {
    setMoveOpen(false);
    setShareOpen(false);
    setHistoryOpen(false);
  }, [documentId]);

  const pageSummary = useMemo(
    () =>
      documentId
        ? pages.find(page => page.id === documentId && page.project_id === document?.project_id)
        : undefined,
    [pages, documentId, document?.project_id]
  );
  const resolvedProjectName = document?.project_id
    ? projectName ?? pageSummary?.project_name ?? document.project_name ?? null
    : null;
  const resolvedProjectColor = document?.project_id
    ? pageSummary?.project_color ?? document.project_color ?? null
    : null;
  const subpageCount = useMemo(
    () => (documentId ? countSubpages(pages, documentId) : 0),
    [pages, documentId]
  );

  if (!document) {
    return { projectControl: null, shareButton: null, menuItems: [] as MenuProps['items'], modals: null };
  }

  const projectActionLabel = document.project_id
    ? t('changeProject', { defaultValue: 'Change project' })
    : t('connectProject', { defaultValue: 'Connect to project' });

  const projectTooltip = document.project_id
    ? projectActionLabel
    : t('noProjectHint', { defaultValue: 'Team-wide page. Click to connect to a project.' });

  const historyLabel = t('versionHistory', { defaultValue: 'Version history' });
  const shareStatusLabel = document.is_shared
    ? t('sharedStatus', { defaultValue: 'Shared' })
    : t('notSharedStatus', { defaultValue: 'Not shared' });
  const shareStatusTooltip = t('shareStatusTooltip', {
    status: shareStatusLabel,
    defaultValue: 'Sharing status: {{status}}',
  });

  // Save pending typing first, so it is part of the history being shown.
  const openHistory = async () => {
    const requestedId = documentIdRef.current;
    // The user may have opened another page while the save was still pending.
    if ((await beforeMove()) && documentIdRef.current === requestedId) setHistoryOpen(true);
  };

  const projectControl = document.can_manage ? (
    <Tooltip title={projectTooltip}>
      <Button
        type="text"
        size="small"
        className="docs-project-chip"
        aria-label={projectActionLabel}
        onClick={() => setMoveOpen(true)}
        style={{
          color: token.colorTextSecondary,
          border: `1px solid ${token.colorBorderSecondary}`,
          background: document.project_id ? token.colorFillAlter : 'transparent',
          borderStyle: document.project_id ? 'solid' : 'dashed',
        }}
        icon={
          document.project_id && resolvedProjectColor ? (
            <span
              aria-hidden="true"
              className="docs-project-dot"
              style={{ background: resolvedProjectColor }}
            />
          ) : (
            <FolderOutlined aria-hidden="true" />
          )
        }
      >
        <span className="max-w-[160px] truncate">
          {document.project_id ? resolvedProjectName || projectActionLabel : projectActionLabel}
        </span>
      </Button>
    </Tooltip>
  ) : null;

  const shareButton = document.can_manage ? (
    <Button
      size="small"
      aria-label={t('shareWithStatus', {
        status: shareStatusLabel,
        defaultValue: 'Share, currently {{status}}',
      })}
      title={shareStatusTooltip}
      icon={<ShareAltOutlined />}
      onClick={() => setShareOpen(true)}
    >
      <span className="inline-flex items-center gap-1.5">
        {t('share', { defaultValue: 'Share' })}
        {document.is_shared ? (
          <span
            aria-hidden="true"
            className="docs-share-dot"
            style={{ background: token.colorSuccess }}
          />
        ) : null}
      </span>
    </Button>
  ) : null;

  const menuItems: MenuProps['items'] = [
    {
      key: 'history',
      icon: <HistoryOutlined aria-hidden="true" />,
      label: historyLabel,
      onClick: () => void openHistory(),
    },
  ];

  const modals = (
    <Fragment key={document.id}>
      {historyOpen ? (
        <Suspense fallback={null}>
          <DocsVersionHistory
            document={document}
            onClose={() => setHistoryOpen(false)}
            onRestored={onRestored}
          />
        </Suspense>
      ) : null}
      {document.can_manage ? (
        <>
          <DocsMoveModal
            documentId={document.id}
            projectId={document.project_id}
            subpageCount={subpageCount}
            open={moveOpen}
            onClose={() => setMoveOpen(false)}
            beforeMove={beforeMove}
            onMoved={onMoved}
          />
          <DocsShareModal
            documentId={document.id}
            projectId={document.project_id}
            projectName={resolvedProjectName}
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            onSharedChange={shared => onSharedChange(document.id, shared)}
          />
        </>
      ) : null}
    </Fragment>
  );

  return { projectControl, shareButton, menuItems, modals };
};
