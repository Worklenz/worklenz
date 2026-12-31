import { Alert, Flex, Modal, Select, Typography, message } from '@/shared/antd-imports';
import { isAxiosError } from 'axios';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { teamDocumentsApiService } from '@/api/projects/docs/team-documents.api.service';
import { projectsApiService } from '@/api/projects/projects.api.service';
import { IProjectDocument } from '@/types/project/project-documents.types';
import { decodeHtmlEntities } from '@/utils/html-entities';

const NO_PROJECT = 'none';

interface DocsMoveModalProps {
  documentId: string;
  projectId: string | null;
  subpageCount: number;
  open: boolean;
  onClose: () => void;
  /** Saves pending edits. Resolving false cancels the move. */
  beforeMove: () => Promise<boolean>;
  onMoved: (document: IProjectDocument, movedIds: string[]) => void;
}

export const DocsMoveModal = ({
  documentId,
  projectId,
  subpageCount,
  open,
  onClose,
  beforeMove,
  onMoved,
}: DocsMoveModalProps) => {
  const { t } = useTranslation('project-view-docs');
  const [target, setTarget] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [projects, setProjects] = useState<Array<{ value: string; label: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [moving, setMoving] = useState(false);

  useEffect(() => {
    if (open) {
      setTarget(null);
      setSearch('');
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setLoadFailed(false);
    const timer = window.setTimeout(() => {
      void projectsApiService
        .getProjects(1, 50, 'name', 'ASC', search)
        .then(response => {
          if (!current) return;
          if (!response.done) throw new Error('Projects unavailable');
          setProjects(
            (response.body.data || [])
              .filter(project => project.id && project.id !== projectId)
              .map(project => ({
                value: project.id as string,
                label: decodeHtmlEntities(project.name),
              }))
          );
        })
        .catch(() => current && setLoadFailed(true))
        .finally(() => current && setLoading(false));
    }, search ? 300 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [open, search, projectId]);

  const options = [
    ...(projectId ? [{ value: NO_PROJECT, label: t('noProject', { defaultValue: 'No project' }) }] : []),
    ...projects,
  ];

  const move = async () => {
    if (!target) return;
    setMoving(true);
    try {
      if (!(await beforeMove())) return;
      const response = await teamDocumentsApiService.move(documentId, target === NO_PROJECT ? null : target);
      if (!response.done || !response.body?.document) throw new Error('Move failed');
      onClose();
      onMoved(response.body.document, response.body.moved_ids);
    } catch (error) {
      const reason = isAxiosError(error) ? (error.response?.data?.message as string | undefined) : undefined;
      message.error(reason || t('moveFailed', { defaultValue: "Couldn't move the page. Try again." }));
    } finally {
      setMoving(false);
    }
  };

  const projectLabel = t('project', { defaultValue: 'Project' });

  // Once a move starts the modal stays open until it finishes: closing it would let the
  // page be edited, and those edits would be replaced by the moved page.
  return (
    <Modal
      open={open}
      onCancel={moving ? undefined : onClose}
      closable={!moving}
      maskClosable={!moving}
      keyboard={!moving}
      destroyOnHidden
      title={projectId
        ? t('changeProject', { defaultValue: 'Change project' })
        : t('connectProject', { defaultValue: 'Connect to project' })}
      okText={t('movePage', { defaultValue: 'Move page' })}
      cancelText={t('cancel', { defaultValue: 'Cancel' })}
      okButtonProps={{ disabled: !target, loading: moving }}
      cancelButtonProps={{ disabled: moving }}
      onOk={() => void move()}
    >
      <Flex vertical gap={12}>
        <label>
          <Typography.Text strong>{projectLabel}</Typography.Text>
          <Select
            className="mt-1 w-full"
            aria-label={projectLabel}
            showSearch
            filterOption={false}
            loading={loading}
            disabled={moving}
            value={target}
            placeholder={t('selectProject', { defaultValue: 'Select a project' })}
            options={options}
            onSearch={setSearch}
            onChange={setTarget}
          />
        </label>
        {loadFailed ? (
          <Alert type="error" showIcon message={t('projectsLoadFailed', { defaultValue: "Couldn't load projects" })} />
        ) : null}
        {target ? (
          <Alert
            type="warning"
            showIcon
            message={target === NO_PROJECT
              ? t('audienceTeam', { defaultValue: 'Everyone on your team, except guests, will be able to open and edit this page.' })
              : t('audienceProject', { defaultValue: 'Only people with access to the selected project will be able to open this page.' })}
            description={
              <>
                {subpageCount > 0 ? (
                  <div>{t('moveSubpages', { total: subpageCount, defaultValue: 'Subpages moving with it: {{total}}' })}</div>
                ) : null}
                <div>{t('moveRevokesLinks', { defaultValue: 'Public links to the moved pages are turned off.' })}</div>
              </>
            }
          />
        ) : null}
      </Flex>
    </Modal>
  );
};
