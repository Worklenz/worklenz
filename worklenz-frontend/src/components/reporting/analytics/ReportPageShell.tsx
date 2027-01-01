import React, { useEffect } from 'react';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_analytics_report_visit } from '@/shared/worklenz-analytics-events';
import { AnalyticsExportMenu, type AnalyticsExportFormat } from './AnalyticsExportMenu';
import { AnalyticsScheduleAction } from './schedule/AnalyticsScheduleAction';
import { CustomReportOptionsMenu } from './templates/CustomReportOptionsMenu';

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
  children,
}) => {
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
    <div className="wl-report">
      <header className="wl-page-head wl-report-head">
        <h1 className="wl-page-title">{title}</h1>

        {hasToolbar && (
          <div className="wl-report-actions">
            {filters}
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
          </div>
        )}
      </header>

      <div className="wl-report-body">{children}</div>
    </div>
  );
};
