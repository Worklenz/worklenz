import { Badge, Button, Tooltip } from '@/shared/antd-imports';
import { FolderOutlined, HistoryOutlined, ShareAltOutlined } from '@ant-design/icons';
import { lazy, Suspense, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { IProjectDocument, IProjectDocumentSummary } from '@/types/project/project-documents.types';

import { DocsMoveModal } from './DocsMoveModal';
import { DocsShareModal } from './DocsShareModal';

// Loaded on demand: it brings its own copy of the editor for the preview.
const DocsVersionHistory = lazy(() =>
  import('./DocsVersionHistory').then(module => ({ default: module.DocsVersionHistory }))
);

interface DocsPageActionsProps {
  document: IProjectDocument;
  pages: IProjectDocumentSummary[];
  beforeMove: () => Promise<boolean>;
  onMoved: (document: IProjectDocument, movedIds: string[]) => void;
  onSharedChange: (documentId: string, shared: boolean) => void;
  onRestored: (document: IProjectDocument) => void;
}

export const countSubpages = (pages: IProjectDocumentSummary[], id: string): number =>
  pages
    .filter(page => page.parent_id === id)
    .reduce((total, child) => total + 1 + countSubpages(pages, child.id), 0);

/** Version history for everyone; project connection and sharing for people who manage the page. */
export const DocsPageActions = ({
  document,
  pages,
  beforeMove,
  onMoved,
  onSharedChange,
  onRestored,
}: DocsPageActionsProps) => {
  const { t } = useTranslation('project-view-docs');
  const [moveOpen, setMoveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const subpageCount = useMemo(() => countSubpages(pages, document.id), [pages, document.id]);

  const projectLabel = document.project_id
    ? t('changeProject', { defaultValue: 'Change project' })
    : t('connectProject', { defaultValue: 'Connect to project' });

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
    if (await beforeMove()) setHistoryOpen(true);
  };

  return (
    <>
      <Tooltip title={historyLabel}>
        <Button
          type="text"
          size="small"
          aria-label={historyLabel}
          icon={<HistoryOutlined />}
          onClick={() => void openHistory()}
        />
      </Tooltip>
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
          <Tooltip title={projectLabel}>
            <Button
              type="text"
              size="small"
              aria-label={projectLabel}
              icon={<FolderOutlined />}
              onClick={() => setMoveOpen(true)}
            />
          </Tooltip>
          <Button
            size="small"
            aria-label={t('shareWithStatus', {
              status: shareStatusLabel,
              defaultValue: 'Share, currently {{status}}',
            })}
            title={shareStatusTooltip}
            icon={
              <Badge dot status={document.is_shared ? 'success' : 'default'}>
                <ShareAltOutlined />
              </Badge>
            }
            onClick={() => setShareOpen(true)}
          >
            {t('share', { defaultValue: 'Share' })}
          </Button>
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
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            onSharedChange={shared => onSharedChange(document.id, shared)}
          />
        </>
      ) : null}
    </>
  );
};
