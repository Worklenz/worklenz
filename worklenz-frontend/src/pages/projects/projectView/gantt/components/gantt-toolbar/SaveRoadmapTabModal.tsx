import React, { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Input, Modal } from '@/shared/antd-imports';
import type { SavedViewVisibility } from '@/types/project/project-saved-views.types';
import {
  ROADMAP_TAB_NAME_MAX_LENGTH,
  RoadmapTabNameError,
  validateRoadmapTabName,
} from '@/utils/roadmap-layout-permissions';

interface SaveRoadmapTabModalProps {
  open: boolean;
  /** Shared when the user manages the project's tabs, personal otherwise. */
  visibility: SavedViewVisibility;
  /** Names of the tabs this user can already see; the new name must differ from all of them. */
  visibleTabNames: string[];
  /** Creates the tab. Reject with the server's message to show it in the dialog. */
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}

/** Dialog behind "Save as new tab": asks for a name and says who will see the new tab. */
const SaveRoadmapTabModal: React.FC<SaveRoadmapTabModalProps> = memo(
  ({ open, visibility, visibleTabNames, onSubmit, onCancel }) => {
    const { t } = useTranslation('gantt');
    const [name, setName] = useState('');
    const [touched, setTouched] = useState(false);
    const [saving, setSaving] = useState(false);
    const [serverError, setServerError] = useState<string | null>(null);

    useEffect(() => {
      if (!open) return;
      setName('');
      setTouched(false);
      setServerError(null);
      setSaving(false);
    }, [open]);

    const errorCode: RoadmapTabNameError | null = validateRoadmapTabName(name, visibleTabNames);
    const errorText: Record<RoadmapTabNameError, string> = {
      required: t('layout.saveAsNew.nameRequired', { defaultValue: 'Enter a name for the tab.' }),
      tooLong: t('layout.saveAsNew.nameTooLong', {
        defaultValue: 'The name can be at most {{max}} characters.',
        max: ROADMAP_TAB_NAME_MAX_LENGTH,
      }),
      duplicate: t('layout.saveAsNew.nameTaken', {
        defaultValue: 'You already have a Roadmap tab with this name.',
      }),
    };

    const submit = async () => {
      setTouched(true);
      if (errorCode || saving) return;
      setSaving(true);
      setServerError(null);
      try {
        await onSubmit(name.trim());
      } catch (error) {
        setServerError(
          typeof error === 'string' && error
            ? error
            : t('layout.saveAsNew.failed', { defaultValue: 'Could not create the tab.' })
        );
        setSaving(false);
      }
    };

    return (
      <Modal
        open={open}
        title={t('layout.saveAsNew.title', { defaultValue: 'Save as new tab' })}
        okText={t('layout.saveAsNew.ok', { defaultValue: 'Create tab' })}
        cancelText={t('layout.saveAsNew.cancel', { defaultValue: 'Cancel' })}
        confirmLoading={saving}
        onOk={submit}
        onCancel={onCancel}
        destroyOnClose
      >
        <p data-testid="save-as-new-tab-visibility" style={{ marginTop: 0 }}>
          {visibility === 'shared'
            ? t('layout.saveAsNew.sharedNote', {
                defaultValue: 'This tab will be visible to the whole project.',
              })
            : t('layout.saveAsNew.personalNote', {
                defaultValue: 'Only you will see this tab.',
              })}
        </p>
        <label htmlFor="roadmap-new-tab-name" style={{ fontWeight: 500 }}>
          {t('layout.saveAsNew.nameLabel', { defaultValue: 'Tab name' })}
        </label>
        <Input
          id="roadmap-new-tab-name"
          value={name}
          maxLength={ROADMAP_TAB_NAME_MAX_LENGTH + 20}
          status={touched && errorCode ? 'error' : undefined}
          placeholder={t('layout.saveAsNew.namePlaceholder', { defaultValue: 'e.g. By priority' })}
          onChange={event => {
            setName(event.target.value);
            setTouched(true);
            setServerError(null);
          }}
          onPressEnter={submit}
          autoFocus
          style={{ marginTop: 4 }}
        />
        {touched && errorCode && (
          <div role="alert" style={{ color: 'var(--ant-color-error)', fontSize: 12, marginTop: 4 }}>
            {errorText[errorCode]}
          </div>
        )}
        {serverError && <Alert type="error" showIcon message={serverError} style={{ marginTop: 12 }} />}
      </Modal>
    );
  }
);
SaveRoadmapTabModal.displayName = 'SaveRoadmapTabModal';

export default SaveRoadmapTabModal;
