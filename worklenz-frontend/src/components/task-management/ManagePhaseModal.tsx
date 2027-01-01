import React from 'react';
import { Modal, Button } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useAppSelector } from '@/hooks/useAppSelector';
import ManagePhaseContent from './ManagePhaseContent';
import { isSoftwareProjectType } from '@/lib/project/software-project';


interface ManagePhaseModalProps {
  open: boolean;
  onClose: () => void;
  projectId?: string;
  // Forwarded to ManagePhaseContent — see its own doc comment. Only the
  // Roadmap tab passes this.
  enableDates?: boolean;
}

/**
 * Standalone Modal wrapper around ManagePhaseContent, kept for call sites
 * that still want the phase manager as a popup (e.g. Gantt, task filters).
 */
const ManagePhaseModal: React.FC<ManagePhaseModalProps> = ({ open, onClose, projectId, enableDates }) => {
  const { t } = useTranslation('phases-drawer');
  const { project } = useAppSelector(state => state.projectReducer);

  return (
    <Modal
      title={
        <div className="flex items-center gap-2">
          {t('configure')}
          <span className="wl-badge">
            {isSoftwareProjectType(project?.project_type)
              ? t('sprintsText', { defaultValue: 'Sprints' })
              : t('phasesText', { defaultValue: 'Phases' })}
          </span>
        </div>
      }
      open={open}
      onCancel={onClose}
      width={720}
      style={{ top: 20 }}
      styles={{
        body: {
          maxHeight: 'calc(100vh - 200px)',
          overflowY: 'auto',
          paddingBlock: 8,
        },
      }}
      footer={<Button onClick={onClose}>{t('close')}</Button>}
      className="phase-manage-modal"
      destroyOnHidden
    >
      {open && <ManagePhaseContent projectId={projectId} enableDates={enableDates} />}
    </Modal>
  );
};

export default ManagePhaseModal;
