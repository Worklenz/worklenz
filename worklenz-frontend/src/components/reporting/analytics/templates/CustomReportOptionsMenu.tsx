import React, { useEffect, useRef, useState } from 'react';
import {
  Button,
  Dropdown,
  Input,
  Modal,
  Typography,
  message,
} from '@/shared/antd-imports';
import {
  DeleteOutlined,
  EditOutlined,
  MoreOutlined,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_custom_report_template_delete } from '@/shared/worklenz-analytics-events';
import { analyticsTemplatesApiService } from '@/api/reporting/analytics-templates.api.service';
import { useAnalyticsCustomReports } from '@/features/reporting/analytics-custom-reports';
import { analyticsPath } from '@/lib/reporting/analytics-nav';
import { TEMPLATE_NAME_MAX_LENGTH } from '@/lib/reporting/analytics-constants';
import logger from '@/utils/errorLogger';

const { Text } = Typography;

export interface CustomReportOptionsMenuProps {
  templateId: string;
  templateName: string;
}

/** Edit / Delete menu for a saved custom report (shown next to Export & Schedule). */
export const CustomReportOptionsMenu: React.FC<CustomReportOptionsMenuProps> = ({
  templateId,
  templateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const navigate = useNavigate();
  const { upsertCustomReport, removeCustomReport, customReports } = useAnalyticsCustomReports();

  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState(templateName);
  const [busy, setBusy] = useState(false);
  const editInFlightRef = useRef(false);

  useEffect(() => {
    if (editOpen) {
      setEditName(templateName);
    }
  }, [editOpen, templateName]);

  const handleEdit = async () => {
    const nextName = editName.trim();
    if (!nextName || editInFlightRef.current) return;

    editInFlightRef.current = true;
    try {
      setBusy(true);
      const res = await analyticsTemplatesApiService.renameTemplate(templateId, nextName);
      if (res.done) {
        const existing = customReports.find(report => report.id === templateId);
        upsertCustomReport({
          id: templateId,
          name: nextName,
          description: existing?.description,
          sourceKind: existing?.sourceKind,
          createdAt: existing?.createdAt ?? new Date().toISOString(),
          accessedAt: existing?.accessedAt,
          creatorName: existing?.creatorName,
          filters: existing?.filters,
        });
        message.success(t('templateRenamed', { defaultValue: 'Template renamed' }));
        setEditOpen(false);
      } else {
        message.error(
          res.message || t('templateActionFailed', { defaultValue: 'Action failed' })
        );
      }
    } catch (error) {
      logger.error('Failed to rename custom report', error);
      message.error(t('templateActionFailed', { defaultValue: 'Action failed' }));
    } finally {
      setBusy(false);
      editInFlightRef.current = false;
    }
  };

  const handleDelete = () => {
    Modal.confirm({
      title: t('deleteCustomReportConfirm', {
        defaultValue: 'Delete this custom report?',
      }),
      content: t('deleteCustomReportConfirmHint', {
        defaultValue: 'This cannot be undone.',
      }),
      okType: 'danger',
      okText: t('editCustomReportDelete', { defaultValue: 'Delete' }),
      cancelText: t('cancel', { defaultValue: 'Cancel' }),
      onOk: async () => {
        try {
          const res = await analyticsTemplatesApiService.deleteTemplate(templateId);
          if (res.done) {
            trackMixpanelEvent(evt_custom_report_template_delete, {
              template_id: templateId,
            });
            removeCustomReport(templateId);
            message.success(
              t('customReportDeleted', { defaultValue: 'Custom report deleted' })
            );
            navigate(analyticsPath());
          } else {
            message.error(
              res.message || t('templateActionFailed', { defaultValue: 'Action failed' })
            );
          }
        } catch (error) {
          logger.error('Failed to delete custom report', error);
          message.error(t('templateActionFailed', { defaultValue: 'Action failed' }));
        }
      },
    });
  };

  return (
    <>
      <Dropdown
        trigger={['click']}
        placement="bottomRight"
        disabled={busy}
        menu={{
          items: [
            {
              key: 'edit',
              icon: <EditOutlined />,
              label: t('editCustomReport', { defaultValue: 'Edit' }),
              onClick: () => setEditOpen(true),
            },
            {
              key: 'delete',
              icon: <DeleteOutlined />,
              danger: true,
              label: t('editCustomReportDelete', { defaultValue: 'Delete' }),
              onClick: handleDelete,
            },
          ],
        }}
      >
        <Button
          type="text"
          icon={<MoreOutlined />}
          aria-label={t('customReportOptionsAria', {
            defaultValue: 'Custom report options',
          })}
          aria-haspopup="menu"
        />
      </Dropdown>

      <Modal
        open={editOpen}
        title={t('editCustomReportTitle', { defaultValue: 'Edit custom report' })}
        onCancel={() => setEditOpen(false)}
        onOk={() => void handleEdit()}
        confirmLoading={busy}
        okText={t('saveTemplate', { defaultValue: 'Save' })}
        cancelText={t('cancel', { defaultValue: 'Cancel' })}
        destroyOnClose
      >
        <Text type="secondary" style={{ display: 'block', marginBottom: 8 }}>
          {t('templateName', { defaultValue: 'Template name' })}
        </Text>
        <Input
          value={editName}
          maxLength={TEMPLATE_NAME_MAX_LENGTH}
          onChange={e => setEditName(e.target.value)}
          onPressEnter={() => void handleEdit()}
          aria-label={t('templateName', { defaultValue: 'Template name' })}
        />
      </Modal>
    </>
  );
};
