import React, { useEffect } from 'react';
import { Flex, Space, Typography, theme } from '@/shared/antd-imports';
import { AllTimeLabel } from '../approved-only/AllTimeLabel';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_analytics_report_visit } from '@/shared/worklenz-analytics-events';
import { AnalyticsExportMenu, type AnalyticsExportFormat } from './AnalyticsExportMenu';
import { AnalyticsScheduleAction } from './schedule/AnalyticsScheduleAction';
import { CustomReportOptionsMenu } from './templates/CustomReportOptionsMenu';

const { Title } = Typography;

export interface ReportPageShellScheduleConfig {
  reportKind: string;
  reportName: string;
  templateId?: string | null;
  getFilters: () => Record<string, unknown>;
  disabled?: boolean;
}

export interface ReportPageShellCustomReportConfig {
  templateId: string;
  templateName: string;
}

export interface ReportPageShellProps {
  title: string;
  filters?: React.ReactNode;
  onExport?: (format: AnalyticsExportFormat) => void;
  exportDisabled?: boolean;
  exportFormats?: AnalyticsExportFormat[];
  exportLoading?: boolean;
  /** When set, shows Schedule next to Export (prototype flow). */
  schedule?: ReportPageShellScheduleConfig;
  /** When set (custom report view), shows Edit/Delete options after Schedule. */
  customReport?: ReportPageShellCustomReportConfig;
  actions?: React.ReactNode;
  /** Set by reports with logged time that the approved-time setting does not filter. */
  allTimeLabel?: boolean;
  children: React.ReactNode;
}

export const ReportPageShell: React.FC<ReportPageShellProps> = ({
  title,
  filters,
  onExport,
  exportDisabled,
  exportFormats,
  exportLoading,
  schedule,
  customReport,
  actions,
  allTimeLabel,
  children,
}) => {
  const { token } = theme.useToken();
  const { trackMixpanelEvent } = useMixpanelTracking();
  const reportKind = schedule?.reportKind;
  const customTemplateId = customReport?.templateId;

  useEffect(() => {
    if (!reportKind) return;
    trackMixpanelEvent(evt_analytics_report_visit, {
      report: reportKind,
      ...(customTemplateId ? { template_id: customTemplateId } : {}),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportKind, customTemplateId]);

  const hasToolbar = !!(filters || onExport || actions || schedule || customReport);

  return (
    <Flex vertical gap={16} style={{ minHeight: '100%' }}>
      <Title level={3} style={{ margin: 0 }}>
        {title}
      </Title>

      {allTimeLabel && <AllTimeLabel />}

      {hasToolbar && (
        <div
          style={{
            padding: 12,
            borderRadius: token.borderRadiusLG,
            border: `1px solid ${token.colorBorderSecondary}`,
            background: token.colorBgContainer,
          }}
        >
          <Flex
            justify="space-between"
            align="center"
            gap={12}
            wrap="wrap"
            style={{ width: '100%' }}
          >
            <div style={{ flex: '1 1 auto', minWidth: 0 }}>{filters}</div>
            {(actions || onExport || schedule || customReport) && (
              <Space wrap size={8}>
                {actions}
                {onExport && (
                  <AnalyticsExportMenu
                    onExport={onExport}
                    disabled={exportDisabled}
                    formats={exportFormats}
                    loading={exportLoading}
                  />
                )}
                {schedule && (
                  <AnalyticsScheduleAction
                    reportKind={schedule.reportKind}
                    reportName={schedule.reportName}
                    templateId={schedule.templateId}
                    getFilters={schedule.getFilters}
                    disabled={schedule.disabled}
                  />
                )}
                {customReport && (
                  <CustomReportOptionsMenu
                    templateId={customReport.templateId}
                    templateName={customReport.templateName}
                  />
                )}
              </Space>
            )}
          </Flex>
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0 }}>{children}</div>
    </Flex>
  );
};
