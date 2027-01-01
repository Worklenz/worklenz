import React from 'react';
import { Modal, Button } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import ManageStatusContent from './ManageStatusContent';


interface ManageStatusModalProps {
  open: boolean;
  onClose: () => void;
  projectId?: string;
}

/**
 * Standalone Modal wrapper around ManageStatusContent, kept for call sites
 * that still want the status manager as a popup (e.g. Gantt, task filters).
 */
const ManageStatusModal: React.FC<ManageStatusModalProps> = ({ open, onClose, projectId }) => {
  const { t } = useTranslation('task-list-filters');

  return (
    <Modal
      title={t('manageStatuses')}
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
      className="status-manage-modal"
      destroyOnHidden
    >
      {open && <ManageStatusContent projectId={projectId} />}
    </Modal>
  );
};

export default ManageStatusModal;
