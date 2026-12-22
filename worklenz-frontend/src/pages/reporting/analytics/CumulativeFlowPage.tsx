import { useLatestAnalyticsSeriesRequest } from '@/hooks/useLatestAnalyticsSeriesRequest';
import { useScopedAnalyticsSeriesData } from '@/hooks/useScopedAnalyticsSeriesData';
import { areAnalyticsProjectResponsesComplete, useAnalyticsProjectOptionsLoader } from '@/hooks/useAnalyticsProjectOptionsLoader';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Flex, message } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_analytics_report_export } from '@/shared/worklenz-analytics-events';
import dayjs from 'dayjs';
import { BOUNDED_ANALYTICS_DATE_PRESETS, resolveAnalyticsDateBounds } from '@/utils/date-presets';

import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppSelector } from '@/hooks/useAppSelector';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { analyticsCfdApiService } from '@/api/reporting/analytics-cfd.api.service';
import { useAuthService } from '@/hooks/useAuth';
import {
  downloadAnalyticsBrandedPdf,
  resolveAnalyticsPdfLogoUrl,
} from '@/lib/reporting/analytics-branded-pdf';
import { buildAnalyticsPdfFilterDetails } from '@/lib/reporting/analytics-pdf-filter-details';
import {
  AnalyticsFilterBar,
  AnalyticsTemplateActions,
  ChartTableWrapper,
  ReportErrorState,
  ReportLoadingSkeleton,
  ReportPageShell,
  type AnalyticsExportFormat,
} from '@/components/reporting/analytics';
import type { FilterOption } from '@/components/common/filters/MultiSelectFilterPill';
import { CfdChart, type CfdChartHandle } from '@/components/reporting/analytics/cfd/CfdChart';
import { CfdKpiTiles } from '@/components/reporting/analytics/cfd/CfdKpiTiles';
import { CfdStatusLegend } from '@/components/reporting/analytics/cfd/CfdStatusLegend';
import { CfdTable } from '@/components/reporting/analytics/cfd/CfdTable';
import { useAnalyticsReportTemplates } from '@/hooks/useAnalyticsReportTemplates';
import {
  usePersistedAnalyticsFilters,
} from '@/hooks/usePersistedAnalyticsFilters';
import { applyCommonAnalyticsTemplateFilters } from '@/lib/reporting/analytics-template-filters';
import { ANALYTICS_BASE_PATH } from '@/lib/reporting/analytics-nav';
import {
  getAnalyticsDashboardPermissions,
  resolveAnalyticsActorRole,
} from '@/lib/reporting/analytics-permissions';
import { buildAnalyticsScheduleFilters } from '@/lib/reporting/analytics-schedule-filters';
import { downloadBlob, downloadText } from '@/lib/reporting/download-file';
import { analyticsDisplayText } from '@/lib/reporting/analytics-display-text';
import type {
  CfdSeriesFilters,
  CfdSeriesResponse,
  CfdStatusMeta,
} from '@/types/reporting/analytics-cfd.types';
import type { AnalyticsReportTemplate } from '@/types/reporting/analytics-velocity.types';

const DEFAULT_GROUP_BY = 'all' as const;
const DEFAULT_SMOOTHING = 'raw' as const;

export interface CumulativeFlowPageProps {
  customTemplateId?: string;
  customTemplateName?: string;
}

const CumulativeFlowPage: React.FC<CumulativeFlowPageProps> = ({
  customTemplateId,
  customTemplateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const baseTitle = t('cumulativeFlow', { defaultValue: 'Cumulative Flow' });

  const authService = useAuthService();
  const session = authService.getCurrentSession();
  const teamsList = useAppSelector(state => state.teamReducer.teamsList);
  const permissions = getAnalyticsDashboardPermissions({
    role: resolveAnalyticsActorRole(session),
    userId: session?.id,
  });

  const {
    datePreset,
    customRange,
    setDateFilter,
    selectedProjectIds,
    setSelectedProjectIds,
    setAutomaticProjectIds,
    setAutomaticTeamIds,
    selectedTeamIds,
    setSelectedTeamIds,
    hasRestoredFilters,
  } = usePersistedAnalyticsFilters({
    reportKind: 'cumulative-flow',
    customTemplateId,
  });
  const [projectOptions, setProjectOptions] = useState<FilterOption[]>([]);
  const [filtersLoading, setFiltersLoading] = useState(true);

  const [wipThresholds, setWipThresholds] = useState<Record<string, number>>({});
  const [statusOrder, setStatusOrder] = useState<string[]>([]);
  const [visibleStatusIds, setVisibleStatusIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chartRef = useRef<CfdChartHandle>(null);
  /** Tracks last rollup mode so switching category ? detail resets visible bands. */
  const lastRollupMode = useRef<boolean | null>(null);
  const skipDefaultTemplate = hasRestoredFilters;

  const applyTemplateFilters = useCallback((template: AnalyticsReportTemplate) => {
    applyCommonAnalyticsTemplateFilters(template.filters_json, {
      setSelectedProjectIds,
      setSelectedTeamIds,
      setDateFilter,
    });
  }, [setSelectedProjectIds, setSelectedTeamIds, setDateFilter]);

  const {
    templates,
    saveOpen,
    setSaveOpen,
    savingTemplate,
    isCustomTemplateView,
    loadTemplates,
    handleSaveTemplate,
    applyTemplate,
  } = useAnalyticsReportTemplates({
    reportKind: 'cumulative-flow',
    customTemplateId,
    onApply: applyTemplateFilters,
    skipDefaultTemplate,
    wasRestored: hasRestoredFilters,
    getFilters: () =>
      buildAnalyticsScheduleFilters({
        selectedProjectIds,
        projectOptionsCount: projectOptions.length,
        selectedTeamIds,
        datePreset,
        dateFrom: dateBounds.date_from,
        dateTo: dateBounds.date_to,
        extra: { custom_range: customRange },
      }),
  });

  const title = (isCustomTemplateView && customTemplateName?.trim()) || baseTitle;
  useDocumentTitle(title);

  const dateBounds = useMemo(
    () => resolveAnalyticsDateBounds(datePreset, customRange),
    [datePreset, customRange]
  );

  const filters: CfdSeriesFilters = useMemo(
    () => ({
      project_ids: selectedProjectIds,
      team_ids: selectedTeamIds,
      status_ids: [],
      date_from: dateBounds.date_from,
      date_to: dateBounds.date_to,
      group_by: DEFAULT_GROUP_BY,
      smoothing: DEFAULT_SMOOTHING,
      wip_thresholds: wipThresholds,
      sprint_overlay: false,
    }),
    [selectedProjectIds, selectedTeamIds, dateBounds, wipThresholds]
  );

  const loadTeamsAndMembers = useCallback(async () => {
    setFiltersLoading(true);
    try {
      const teamsRes = await reportingApiService.getOverviewTeams(true);

      const teams =
        teamsRes.done && Array.isArray(teamsRes.body)
          ? teamsRes.body.map((team: { id?: string; name?: string }) => ({
              value: String(team.id),
              label: team.name || String(team.id),
            }))
          : [];

      const sessionTeamId = session?.team_id ? String(session.team_id) : teams[0]?.value;
      setAutomaticTeamIds(prev => (prev.length > 0 ? prev : sessionTeamId ? [sessionTeamId] : []));
    } catch {
      message.error(
        t('errorDescription', {
          defaultValue: 'We could not load this report. Please try again.',
        })
      );
    } finally {
      setFiltersLoading(false);
    }
  }, [session?.team_id, t]);

  const loadProjectsForTeams = useCallback(async (teamIds: string[], isCurrent: () => boolean) => {
    if (teamIds.length === 0) {
      setProjectOptions([]);
      return;
    }
    try {
      const projectResponses = await Promise.all(
        teamIds.map(teamId => reportingApiService.getOverviewProjectsByTeam(teamId))
      );
      if (!isCurrent() || !areAnalyticsProjectResponsesComplete(projectResponses)) return;
      const projects: FilterOption[] = [];
      const seen = new Set<string>();
      projectResponses.forEach(res => {
        if (res.done && Array.isArray(res.body)) {
          (res.body as Array<{ id: string; name: string }>).forEach(project => {
            if (!seen.has(project.id)) {
              seen.add(project.id);
              projects.push({ value: project.id, label: analyticsDisplayText(project.name) });
            }
          });
        }
      });
      setProjectOptions(projects);
      setAutomaticProjectIds(prev => {
        const allowed = new Set(projects.map(p => p.value));
        // Keep prior picks that are still valid; never auto-select every project.
        return prev.filter(id => allowed.has(id));
      });
    } catch {
      // Preserve existing selections and options when a team request fails.
    }
  }, []);

  const seriesScope = JSON.stringify([session?.team_id, session?.id, customTemplateId]);
  const seriesRequestKey = JSON.stringify([seriesScope, filters]);
  const { data, setData } = useScopedAnalyticsSeriesData<CfdSeriesResponse>(seriesScope, seriesRequestKey);
  const beginSeriesRequest = useLatestAnalyticsSeriesRequest(seriesRequestKey);

  const loadSeries = useCallback(async () => {
    const isCurrent = beginSeriesRequest();
    setLoading(true);
    setError(null);
    try {
      const res = await analyticsCfdApiService.getSeries(filters);
      if (!isCurrent()) return;
      if (res.done && res.body) {
        const localizedStatuses = res.body.statuses.map(status => {
          if (status.id === '__cfd_todo__') {
            return {
              ...status,
              name: t('cfdCategoryTodo', { defaultValue: 'To do' }),
            };
          }
          if (status.id === '__cfd_doing__') {
            return {
              ...status,
              name: t('cfdCategoryDoing', { defaultValue: 'In progress' }),
            };
          }
          if (status.id === '__cfd_done__') {
            return {
              ...status,
              name: t('cfdCategoryDone', { defaultValue: 'Done' }),
            };
          }
          return status;
        });
        const body = { ...res.body, statuses: localizedStatuses };
        setData(body);
        const statuses = body.statuses;
        const ids = statuses.map(s => s.id);
        const isRollup = !!res.body.meta.rollup_by_category;
        const modeChanged =
          lastRollupMode.current !== null && lastRollupMode.current !== isRollup;
        lastRollupMode.current = isRollup;

        setStatusOrder(prev => {
          if (modeChanged || isRollup) return ids;
          const retained = prev.filter(id => ids.includes(id));
          const missing = ids.filter(id => !retained.includes(id));
          return [...retained, ...missing];
        });

        // Category mode: always show To do / In progress / Done.
        // Project mode: cap bands so Chart.js stays responsive.
        const DEFAULT_VISIBLE = 12;
        setVisibleStatusIds(prev => {
          if (isRollup) return ids;
          if (!modeChanged) {
            const stillValid = prev.filter(id => ids.includes(id));
            if (stillValid.length > 0) return stillValid;
          }
          const preferred = [
            ...statuses.filter(s => s.is_doing),
            ...statuses.filter(s => s.is_todo),
            ...statuses.filter(s => !s.is_doing && !s.is_todo && !s.is_done),
            ...statuses.filter(s => s.is_done),
          ];
          const unique: string[] = [];
          for (const s of preferred) {
            if (!unique.includes(s.id)) unique.push(s.id);
            if (unique.length >= DEFAULT_VISIBLE) break;
          }
          return unique.length > 0 ? unique : ids.slice(0, DEFAULT_VISIBLE);
        });
      } else {
        setError(
          res.message ||
            t('errorDescription', {
              defaultValue: 'We could not load this report. Please try again.',
            })
        );
        setData(null);
      }
    } catch {
      if (!isCurrent()) return;
      setError(
        t('errorDescription', {
          defaultValue: 'We could not load this report. Please try again.',
        })
      );
      setData(null);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [filters, t, beginSeriesRequest, setData]);

  useEffect(() => {
    void loadTeamsAndMembers();
  }, [loadTeamsAndMembers]);

  useAnalyticsProjectOptionsLoader(
    selectedTeamIds,
    JSON.stringify([session?.team_id, session?.id, customTemplateId]),
    loadProjectsForTeams
  );

  useEffect(() => {
    if (filtersLoading) return;
    void loadSeries();
  }, [loadSeries, filtersLoading]);

  const breachedStatusIds = useMemo(() => {
    if (!data) return [];
    return [...new Set(data.wip_breaches.map(b => b.status_id))];
  }, [data]);

  const latestBreaches = useMemo(() => {
    if (!data?.wip_breaches.length) return [];
    const lastDate = data.dates[data.dates.length - 1];
    return data.wip_breaches.filter(b => b.date === lastDate);
  }, [data]);

  const handleExport = async (format: AnalyticsExportFormat) => {
    if (!data) return;
    setExporting(true);
    try {
      const stamp = dayjs().format('YYYY-MM-DD');
      if (format === 'csv') {
        const blob = await analyticsCfdApiService.exportCsv(filters);
        downloadBlob(blob, `cfd-matrix-${stamp}.csv`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'cumulative-flow', format });
        return;
      }
      if (format === 'png') {
        const png = chartRef.current?.toPngDataUrl();
        if (!png) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        const res = await fetch(png);
        downloadBlob(await res.blob(), `cfd-${stamp}.png`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'cumulative-flow', format });
        return;
      }
      if (format === 'svg') {
        const svg = chartRef.current?.toSvgMarkup();
        if (!svg) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        downloadText(svg, `cfd-${stamp}.svg`, 'image/svg+xml');
        trackMixpanelEvent(evt_analytics_report_export, { report: 'cumulative-flow', format });
        return;
      }
      if (format === 'pdf') {
        const png = chartRef.current?.toPngDataUrl();
        await downloadAnalyticsBrandedPdf({
          title,
          filename: `cfd-${stamp}.pdf`,
          logoUrl: resolveAnalyticsPdfLogoUrl(teamsList, session?.team_id),
          filterDetails: buildAnalyticsPdfFilterDetails({
            datePreset,
            customRange,
            dateFrom: dateBounds.date_from,
            dateTo: dateBounds.date_to,
            selectedProjectIds,
            projectOptionsCount: projectOptions.length,
            selectedTeamIds,
          }),
          chartPngDataUrl: png,
          chartTitle: baseTitle,
          tableRows: [
            ['Date', ...data.statuses.map(status => status.name)],
            ...data.dates.map((date, index) => [
              date,
              ...data.statuses.map(status => {
                const series = data.series.find(row => row.status_id === status.id);
                return String(series?.values[index] ?? 0);
              }),
            ]),
          ],
          kpis: [
            {
              label: t('cfdKpiWip', { defaultValue: 'Current WIP' }),
              value: String(data.indicators.current_wip),
              tone: '#1890ff',
            },
            {
              label: t('cfdKpiThroughput', { defaultValue: 'Throughput' }),
              value: String(data.indicators.avg_throughput_per_day),
              tone: '#52c41a',
            },
            {
              label: t('cfdKpiCycle', { defaultValue: 'Avg cycle time' }),
              value:
                data.indicators.avg_cycle_days == null
                  ? '—'
                  : String(data.indicators.avg_cycle_days),
              tone: '#faad14',
            },
            {
              label: t('cfdKpiLead', { defaultValue: 'Avg lead time' }),
              value:
                data.indicators.avg_lead_days == null
                  ? '—'
                  : String(data.indicators.avg_lead_days),
              tone: '#722ed1',
            },
          ],
        });
        trackMixpanelEvent(evt_analytics_report_export, { report: 'cumulative-flow', format });
      }
    } catch {
      message.error(t('exportFailed', { defaultValue: 'Export failed' }));
    } finally {
      setExporting(false);
    }
  };

  const cfdFilters = (
    <AnalyticsFilterBar
      projectOptions={projectOptions}
      selectedProjectIds={selectedProjectIds}
      onProjectsChange={setSelectedProjectIds}
      datePreset={datePreset}
      customRange={customRange}
      onDateChange={setDateFilter}
        availableDatePresets={BOUNDED_ANALYTICS_DATE_PRESETS}
      loading={filtersLoading}
    />
  );

  return (
    <ReportPageShell
      title={title}
      filters={cfdFilters}
      onExport={handleExport}
      exportDisabled={!data}
      exportFormats={['csv', 'pdf', 'png', 'svg']}
      exportLoading={exporting}
      schedule={{
        reportKind: 'cumulative-flow',
        reportName: title,
        templateId: customTemplateId,
        getFilters: () =>
      buildAnalyticsScheduleFilters({
        selectedProjectIds,
        projectOptionsCount: projectOptions.length,
        selectedTeamIds,
        datePreset,
        dateFrom: dateBounds.date_from,
        dateTo: dateBounds.date_to,
        extra: { custom_range: customRange },
      }),
      }}
      customReport={
        isCustomTemplateView && customTemplateId
          ? { templateId: customTemplateId, templateName: title }
          : undefined
      }
      actions={
        !isCustomTemplateView ? (
          <AnalyticsTemplateActions
            templates={templates}
            canShare={permissions.canShare}
            saveDisabled={false}
            saveOpen={saveOpen}
            savingTemplate={savingTemplate}
            onSaveOpenChange={setSaveOpen}
            onRefresh={() => void loadTemplates()}
            onApply={applyTemplate}
            onSave={values => void handleSaveTemplate(values)}
          />
        ) : undefined
      }
    >
      {loading && !data ? (
        <ReportLoadingSkeleton />
      ) : error ? (
        <ReportErrorState message={error} onRetry={() => void loadSeries()} />
      ) : (
        <Flex vertical gap={16}>
          {latestBreaches.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message={t('cfdWipBreachTitle', {
                defaultValue: 'WIP limit exceeded',
              })}
              description={t('cfdWipBreachDescription', {
                defaultValue:
                  '{{count}} status(es) are above their WIP threshold on the latest day.',
                count: latestBreaches.length,
              })}
            />
          )}

          {data && <CfdKpiTiles indicators={data.indicators} />}

          <ChartTableWrapper
            chartTitle={title}
            rowCount={data?.dates.length}
            chart={
              <Flex gap={16} wrap="wrap" align="flex-start">
                <div style={{ flex: '1 1 480px', minWidth: 0 }}>
                  {data ? (
                    <CfdChart
                      ref={chartRef}
                      data={data}
                      visibleStatusIds={visibleStatusIds}
                      statusOrder={statusOrder}
                      breachedStatusIds={breachedStatusIds}
                      showSprintOverlay={false}
                    />
                  ) : null}
                </div>
                {data && (
                  <CfdStatusLegend
                    items={statusOrder
                      .map(id => data.statuses.find(s => s.id === id))
                      .filter((s): s is CfdStatusMeta => !!s)
                      .map(status => ({
                        status,
                        visible: visibleStatusIds.includes(status.id),
                        threshold: wipThresholds[status.id],
                      }))}
                    onToggle={(statusId, visible) => {
                      setVisibleStatusIds(prev =>
                        visible
                          ? prev.includes(statusId)
                            ? prev
                            : [...prev, statusId]
                          : prev.filter(id => id !== statusId)
                      );
                    }}
                    onReorder={(from, to) => {
                      setStatusOrder(prev => {
                        const next = [...prev];
                        const [moved] = next.splice(from, 1);
                        next.splice(to, 0, moved);
                        return next;
                      });
                    }}
                    onThresholdChange={(statusId, value) => {
                      setWipThresholds(prev => {
                        const next = { ...prev };
                        if (value === null || value === undefined) {
                          delete next[statusId];
                        } else {
                          next[statusId] = value;
                        }
                        return next;
                      });
                    }}
                  />
                )}
              </Flex>
            }
            table={
              data ? (
                <CfdTable
                  data={data}
                  visibleStatusIds={visibleStatusIds}
                  statusOrder={statusOrder}
                />
              ) : null
            }
          />
        </Flex>
      )}
    </ReportPageShell>
  );
};

export default CumulativeFlowPage;
