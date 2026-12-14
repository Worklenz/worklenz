import { Button, Tooltip } from '@/shared/antd-imports';
import { FolderOutlined, GlobalOutlined, ShareAltOutlined } from '@ant-design/icons';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { IProjectDocument, IProjectDocumentSummary } from '@/types/project/project-documents.types';

import { DocsMoveModal } from './DocsMoveModal';
import { DocsShareModal } from './DocsShareModal';

interface DocsPageActionsProps {
  document: IProjectDocument;
  pages: IProjectDocumentSummary[];
  beforeMove: () => Promise<boolean>;
  onMoved: (document: IProjectDocument, movedIds: string[]) => void;
  onSharedChange: (documentId: string, shared: boolean) => void;
}

export const countSubpages = (pages: IProjectDocumentSummary[], id: string): number =>
  pages
    .filter(page => page.parent_id === id)
    .reduce((total, child) => total + 1 + countSubpages(pages, child.id), 0);

/** Project connection and public sharing, shown to people who may manage the page. */
export const DocsPageActions = ({ document, pages, beforeMove, onMoved, onSharedChange }: DocsPageActionsProps) => {
  const { t } = useTranslation('project-view-docs');
  const [moveOpen, setMoveOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const subpageCount = useMemo(() => countSubpages(pages, document.id), [pages, document.id]);

  if (!document.can_manage) return null;

  const projectLabel = document.project_id
    ? t('changeProject', { defaultValue: 'Change project' })
    : t('connectProject', { defaultValue: 'Connect to project' });

  return (
    <>
      <Tooltip title={projectLabel}>
        <Button type="text" size="small" aria-label={projectLabel} icon={<FolderOutlined />} onClick={() => setMoveOpen(true)} />
      </Tooltip>
      <Button
        size="small"
        icon={document.is_shared ? <GlobalOutlined /> : <ShareAltOutlined />}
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
  );
};
