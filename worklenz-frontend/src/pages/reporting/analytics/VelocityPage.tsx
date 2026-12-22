import { useLatestAnalyticsSeriesRequest } from '@/hooks/useLatestAnalyticsSeriesRequest';
import { useScopedAnalyticsSeriesData } from '@/hooks/useScopedAnalyticsSeriesData';
import { areAnalyticsProjectResponsesComplete, useAnalyticsProjectOptionsLoader } from '@/hooks/useAnalyticsProjectOptionsLoader';
import { formatCsvText } from '@/lib/reporting/csv-export';
import { applyCommonAnalyticsTemplateFilters } from '@/lib/reporting/analytics-template-filters';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Flex,
  message,
} from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import {
  evt_analytics_report_export,
  evt_custom_report_template_save,
} from '@/shared/worklenz-analytics-events';
import { useSearchParams } from 'react-router-dom';
import dayjs from 'dayjs';
import {
  downloadAnalyticsBrandedPdf,
  resolveAnalyticsPdfLogoUrl,
} from '@/lib/reporting/analytics-branded-pdf';
import { buildAnalyticsPdfFilterDetails } from '@/lib/reporting/analytics-pdf-filter-details';
import { resolveAnalyticsDateBounds } from '@/utils/date-presets';
import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { usePersistedAnalyticsFilters } from '@/hooks/usePersistedAnalyticsFilters';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { analyticsVelocityApiService } from '@/api/reporting/analytics-velocity.api.service';
import { analyticsTemplatesApiService } from '@/api/reporting/analytics-templates.api.service';
import { getTeamMembers } from '@/features/team-members/team-members.slice';
import {
  getAnalyticsCustomReportsStorageKey,
  isAnalyticsCustomReportsSessionActive,
  syncVelocityTemplatesToCustomReports,
} from '@/features/reporting/analytics-custom-reports';
import { getUserSession } from '@/utils/session-helper';
import { mapOverviewProjectsToVelocityOptions } from '@/lib/reporting/velocity-project-options';
import {
  AnalyticsFilterBar,
  AnalyticsTemplateActions,
  ChartTableWrapper,
  ReportEmptyState,
  ReportErrorState,
  ReportLoadingSkeleton,
  ReportPageShell,
  type AnalyticsExportFormat,
} from '@/components/reporting/analytics';
import type { FilterOption } from '@/components/common/filters/MultiSelectFilterPill';
import { VelocityChart, type VelocityChartHandle } from '@/components/reporting/analytics/velocity/VelocityChart';
import { VelocityKpiTiles } from '@/components/reporting/analytics/velocity/VelocityKpiTiles';
import { VelocityTable } from '@/components/reporting/analytics/velocity/VelocityTable';
import { ANALYTICS_BASE_PATH } from '@/lib/reporting/analytics-nav';
import {
  getAnalyticsDashboardPermissions,
  resolveAnalyticsActorRole,
} from '@/lib/reporting/analytics-permissions';
import { buildAnalyticsScheduleFilters } from '@/lib/reporting/analytics-schedule-filters';
import { downloadBlob, downloadText } from '@/lib/reporting/download-file';
import type {
  AnalyticsReportTemplate,
  VelocitySeriesFilters,
  VelocitySeriesResponse,
} from '@/types/reporting/analytics-velocity.types';
import type { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

const DEFAULT_VIEW_BY = 'project' as const;
const DEFAULT_METRIC = 'story_points' as const;
const DEFAULT_SPRINT_COUNT = 6;
const DEFAULT_AVG_WINDOW = 3;

export interface VelocityPageProps {
  /** Open as a Custom template under /custom/:id (do not redirect to /velocity). */
  customTemplateId?: string;
  customTemplateName?: string;
}

const VelocityPage: React.FC<VelocityPageProps> = ({
  customTemplateId,
  customTemplateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const dispatch = useAppDispatch();
  const [searchParams, setSearchParams] = useSearchParams();
  const isCustomTemplateView = Boolean(customTemplateId);
  const title =
    (isCustomTemplateView && customTemplateName?.trim()) ||
    t('velocity', { defaultValue: 'Velocity' });
  useDocumentTitle(title);

  const authService = useAuthService();
  const session = authService.getCurrentSession();
  const permissions = getAnalyticsDashboardPermissions({
    role: resolveAnalyticsActorRole(session),
    userId: session?.id,
  });
  const teamMembersState = useAppSelector(state => state.teamMembersReducer.teamMembers);
  const teamsList = useAppSelector(state => state.teamReducer.teamsList);

  const {
    datePreset,
    customRange,
    setDateFilter,
    selectedProjectIds,
    setSelectedProjectIds,
    setAutomaticProjectIds,
    setAutomaticTeamIds,
    selectedMemberIds,
    setSelectedMemberIds,
    selectedTeamIds,
    setSelectedTeamIds,
    hasRestoredFilters,
  } = usePersistedAnalyticsFilters({
    reportKind: 'velocity',
    customTemplateId,
  });
  const [projectOptions, setProjectOptions] = useState<FilterOption[]>([]);
  const [filtersLoading, setFiltersLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);

  const chartRef = useRef<VelocityChartHandle>(null);
  const appliedDefaultTemplate = useRef(false);
  const appliedQueryTemplate = useRef<string | null>(null);
  const pendingQueryTemplateId = useRef<string | null>(
    customTemplateId ?? searchParams.get('template')
  );
  /** Velocity chart is project-wise — require an explicit project before loading. */
  const hasProjectSelection = selectedProjectIds.length > 0;

  // Switching between Custom reports remounts filters for the new template id.
  useEffect(() => {
    if (!customTemplateId) return;
    if (appliedQueryTemplate.current === customTemplateId) return;
    pendingQueryTemplateId.current = customTemplateId;
    appliedDefaultTemplate.current = false;
    void loadTemplates();
    // loadTemplates is stable enough via deps below; intentional on id change only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customTemplateId]);

  const memberOptions: FilterOption[] = useMemo(() => {
    const list = (teamMembersState?.data ?? []) as ITeamMemberViewModel[];
    return list
      .filter(m => m.id)
      .map(m => ({
        value: String(m.id),
        label: m.name || m.email || String(m.id),
      }));
  }, [teamMembersState]);

  const dateBounds = useMemo(
    () => resolveAnalyticsDateBounds(datePreset, customRange),
    [datePreset, customRange]
  );

  const filters: VelocitySeriesFilters = useMemo(
    () => ({
      view_by: DEFAULT_VIEW_BY,
      project_ids: selectedProjectIds,
      member_ids: selectedMemberIds,
      team_ids: selectedTeamIds,
      sprint_count: DEFAULT_SPRINT_COUNT,
      date_from: dateBounds.date_from,
      date_to: dateBounds.date_to,
      metric: DEFAULT_METRIC,
      avg_window: DEFAULT_AVG_WINDOW,
      trend: false,
    }),
    [selectedProjectIds, selectedMemberIds, selectedTeamIds, dateBounds]
  );

  const metricLabel = t('metricStoryPoints', { defaultValue: 'story points' });

  const loadTeamsAndMembers = useCallback(async () => {
    setFiltersLoading(true);
    try {
      const [teamsRes] = await Promise.all([
        reportingApiService.getOverviewTeams(true),
        dispatch(
          getTeamMembers({
            index: 0,
            size: 100,
            field: null,
            order: null,
            search: null,
            all: true,
          })
        ),
      ]);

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
  }, [dispatch, session?.team_id, t]);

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
      const overviewProjects: Array<{ id: string; name: string; project_type?: string }> =
        [];
      const seen = new Set<string>();
      projectResponses.forEach(res => {
        if (res.done && Array.isArray(res.body)) {
          (
            res.body as Array<{ id: string; name: string; project_type?: string }>
          ).forEach(project => {
            if (seen.has(project.id)) return;
            seen.add(project.id);
            overviewProjects.push(project);
          });
        }
      });
      // Keep general + software projects — phase velocity needs general projects.
      const projects = mapOverviewProjectsToVelocityOptions(overviewProjects);
      setProjectOptions(projects);
      // Keep prior picks that are still valid; never auto-select projects.
      setAutomaticProjectIds(prev => {
        const allowed = new Set(projects.map(p => p.value));
        return prev.filter(id => allowed.has(id));
      });
    } catch {
      // Preserve existing selections and options when a team request fails.
    }
  }, []);

  const templateContextRef = useRef({ customTemplateId, hasRestoredFilters });
  templateContextRef.current = { customTemplateId, hasRestoredFilters };

  const applyTemplateFilters = useCallback((template: AnalyticsReportTemplate) => {
    applyCommonAnalyticsTemplateFilters(template.filters_json, {
      setSelectedProjectIds,
      setSelectedMemberIds,
      setSelectedTeamIds,
      setDateFilter,
    });
  }, [setSelectedProjectIds, setSelectedMemberIds, setSelectedTeamIds, setDateFilter]);

  const loadTemplates = useCallback(async () => {
    // Capture before awaits so a workspace switch mid-flight cannot leak templates.
    const sessionAtFetch = getUserSession();
    const storageKeyAtFetch = getAnalyticsCustomReportsStorageKey(
      sessionAtFetch?.team_id,
      sessionAtFetch?.id
    );

    try {
      const res = await analyticsVelocityApiService.listTemplates('velocity');
      if (!isAnalyticsCustomReportsSessionActive(storageKeyAtFetch)) return;
      if (res.done && Array.isArray(res.body)) {
        // Keep All reports → Custom reports + sidebar in sync with every
        // report kind's templates (not just velocity), so saves made on
        // other report pages aren't wiped out when this page syncs.
        try {
          const all = await analyticsTemplatesApiService.listTemplates('all');
          if (all.done && Array.isArray(all.body)) {
            syncVelocityTemplatesToCustomReports(all.body, storageKeyAtFetch);
          }
        } catch {
          // Preserve other report kinds when the all-templates request fails.
        }

        if (!isAnalyticsCustomReportsSessionActive(storageKeyAtFetch)) return;
        if (templateContextRef.current.customTemplateId !== customTemplateId) return;
        const queryTemplateId = pendingQueryTemplateId.current;
        if (queryTemplateId && appliedQueryTemplate.current !== queryTemplateId) {
          const fromQuery = res.body.find(tpl => tpl.id === queryTemplateId);
          if (fromQuery) {
            if (!isCustomTemplateView || !templateContextRef.current.hasRestoredFilters) applyTemplateFilters(fromQuery);
            appliedQueryTemplate.current = queryTemplateId;
            pendingQueryTemplateId.current = null;
            appliedDefaultTemplate.current = true;
            // Drop ?template= only on the builtin Velocity route.
            if (!isCustomTemplateView && searchParams.get('template')) {
              setSearchParams(
                prev => {
                  const next = new URLSearchParams(prev);
                  next.delete('template');
                  return next;
                },
                { replace: true }
              );
            }
            return;
          }
        }

        // Builtin Velocity always starts with no project selected so the
        // "Select a project first" empty state is shown. Do not hydrate
        // project_ids (or other filters) from a saved default template.
        // Custom / ?template= routes still apply full filters above.
        if (!isCustomTemplateView && !appliedDefaultTemplate.current) {
          appliedDefaultTemplate.current = true;
        }
      }
    } catch {
      // templates are optional on first load
    }
  }, [applyTemplateFilters, customTemplateId, isCustomTemplateView, searchParams, setSearchParams, hasRestoredFilters]);

  const seriesScope = JSON.stringify([session?.team_id, session?.id, customTemplateId]);
  const seriesRequestKey = JSON.stringify([seriesScope, filters]);
  const { data, setData } = useScopedAnalyticsSeriesData<VelocitySeriesResponse>(seriesScope, seriesRequestKey);
  const beginSeriesRequest = useLatestAnalyticsSeriesRequest(seriesRequestKey);

  const loadSeries = useCallback(async () => {
    const isCurrent = beginSeriesRequest();
    if (!hasProjectSelection) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await analyticsVelocityApiService.getSeries(filters);
      if (!isCurrent()) return;
      if (res.done && res.body) {
        setData(res.body);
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
  }, [filters, hasProjectSelection, t, beginSeriesRequest, setData]);

  useEffect(() => {
    void loadTeamsAndMembers();
    void loadTemplates();
  }, [loadTeamsAndMembers, loadTemplates]);

  useAnalyticsProjectOptionsLoader(
    selectedTeamIds,
    JSON.stringify([session?.team_id, session?.id, customTemplateId]),
    loadProjectsForTeams
  );

  useEffect(() => {
    void loadSeries();
  }, [loadSeries]);

  const handleExport = async (format: AnalyticsExportFormat) => {
    if (!data) return;
    setExporting(true);
    try {
      const stamp = dayjs().format('YYYY-MM-DD');
      if (format === 'excel') {
        const png = chartRef.current?.toPngDataUrl() ?? null;
        const blob = await analyticsVelocityApiService.exportExcel(filters, png);
        downloadBlob(blob, `velocity-${stamp}.xlsx`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'velocity', format });
        return;
      }
      if (format === 'png') {
        const png = chartRef.current?.toPngDataUrl();
        if (!png) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        const res = await fetch(png);
        downloadBlob(await res.blob(), `velocity-${stamp}.png`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'velocity', format });
        return;
      }
      if (format === 'svg') {
        const svg = chartRef.current?.toSvgMarkup();
        if (!svg) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        downloadText(svg, `velocity-${stamp}.svg`, 'image/svg+xml');
        trackMixpanelEvent(evt_analytics_report_export, { report: 'velocity', format });
        return;
      }
      if (format === 'pdf') {
        const png = chartRef.current?.toPngDataUrl();
        await downloadAnalyticsBrandedPdf({
          title,
          filename: `velocity-${stamp}.pdf`,
          logoUrl: resolveAnalyticsPdfLogoUrl(teamsList, session?.team_id),
          filterDetails: buildAnalyticsPdfFilterDetails({
            datePreset,
            customRange,
            dateFrom: dateBounds.date_from,
            dateTo: dateBounds.date_to,
            selectedProjectIds,
            projectOptionsCount: projectOptions.length,
            selectedTeamIds,
            selectedMemberIds,
          }),
          chartPngDataUrl: png,
          chartTitle: t('velocity', { defaultValue: 'Velocity' }),
          tableRows: [
            ['Sprint', 'Committed', 'Completed', 'Commitment %'],
            ...data.series.map(point => [
              point.sprint_name,
              String(point.committed),
              String(point.completed),
              point.commitment_accuracy == null ? '' : String(point.commitment_accuracy),
            ]),
          ],
          kpis: [
            {
              label: t('kpiAvgVelocity', { defaultValue: 'Avg velocity' }),
              value: String(data.kpis.avg_velocity),
              tone: '#1890ff',
            },
            {
              label: t('kpiCommitment', { defaultValue: 'Commitment accuracy' }),
              value:
                data.kpis.commitment_accuracy_pct == null
                  ? '—'
                  : `${data.kpis.commitment_accuracy_pct}%`,
              tone: '#faad14',
            },
            {
              label: t('kpiLastSprint', { defaultValue: 'Last sprint' }),
              value:
                data.kpis.last_sprint_velocity == null
                  ? '—'
                  : String(data.kpis.last_sprint_velocity),
              tone: '#52c41a',
            },
            {
              label: t('kpiSprints', { defaultValue: 'Sprints' }),
              value: String(data.kpis.completed_sprint_count),
              tone: '#722ed1',
            },
          ],
        });
        trackMixpanelEvent(evt_analytics_report_export, { report: 'velocity', format });
        return;
      }
      if (format === 'csv') {
        const header = 'Sprint,Committed,Completed,Commitment %\n';
        const rows = data.series
          .map(
            p =>
              `${formatCsvText(p.sprint_name)},${p.committed},${p.completed},${
                p.commitment_accuracy ?? ''
              }`
          )
          .join('\n');
        downloadText(header + rows, `velocity-${stamp}.csv`, 'text/csv');
        trackMixpanelEvent(evt_analytics_report_export, { report: 'velocity', format });
      }
    } catch {
      message.error(t('exportFailed', { defaultValue: 'Export failed' }));
    } finally {
      setExporting(false);
    }
  };

  const handleSaveTemplate = async (values: {
    name: string;
    is_workspace_shared: boolean;
    is_default: boolean;
  }) => {
    setSavingTemplate(true);
    try {
      const res = await analyticsVelocityApiService.createTemplate({
        name: values.name,
        is_workspace_shared: values.is_workspace_shared,
        is_default: values.is_default,
        filters: { ...filters, date_preset: datePreset, custom_range: customRange },
      });
      if (res.done) {
        trackMixpanelEvent(evt_custom_report_template_save, {
          report: 'velocity',
          is_workspace_shared: values.is_workspace_shared,
          is_default: values.is_default,
        });
        message.success(
          t('templateSavedToCustom', {
            defaultValue: 'Template saved. Find it under Custom reports.',
          })
        );
        setSaveOpen(false);
        void loadTemplates();
      } else {
        message.error(res.message || t('templateActionFailed', { defaultValue: 'Action failed' }));
      }
    } catch {
      message.error(t('templateActionFailed', { defaultValue: 'Action failed' }));
    } finally {
      setSavingTemplate(false);
    }
  };

  const velocityFilters = (
    <AnalyticsFilterBar
      projectOptions={projectOptions}
      selectedProjectIds={selectedProjectIds}
      onProjectsChange={setSelectedProjectIds}
      memberOptions={memberOptions}
      selectedMemberIds={selectedMemberIds}
      onMembersChange={setSelectedMemberIds}
      datePreset={datePreset}
      customRange={customRange}
      onDateChange={setDateFilter}
      loading={filtersLoading}
    />
  );

  return (
    <ReportPageShell
      title={title}
      filters={velocityFilters}
      onExport={hasProjectSelection ? handleExport : undefined}
      exportDisabled={!data || !hasProjectSelection}
      exportFormats={['excel', 'pdf', 'png', 'svg', 'csv']}
      exportLoading={exporting}
      schedule={{
        reportKind: 'velocity',
        reportName: title,
        templateId: customTemplateId,
        getFilters: () =>
          buildAnalyticsScheduleFilters({
            selectedProjectIds,
            projectOptionsCount: projectOptions.length,
            selectedMemberIds,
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
        isCustomTemplateView ? undefined : (
          <AnalyticsTemplateActions
            canShare={permissions.canShare}
            saveDisabled={!hasProjectSelection}
            saveOpen={saveOpen}
            savingTemplate={savingTemplate}
            onSaveOpenChange={setSaveOpen}
            onSave={values => void handleSaveTemplate(values)}
          />
        )
      }
    >
      {!hasProjectSelection ? (
        <Flex vertical gap={16} style={{ width: '100%' }}>
          <ReportEmptyState
            title={t('velocityNoSelectionTitle', {
              defaultValue: 'Select a project first',
            })}
            description={t('velocityNoSelectionDescription', {
              defaultValue:
                'Choose one or more projects with the Filter button above to view the velocity diagram.',
            })}
          />
          <VelocityTable
            series={[]}
            emptyText={t('velocityNoSelectionTitle', {
              defaultValue: 'Select a project first',
            })}
          />
        </Flex>
      ) : loading && !data ? (
        <ReportLoadingSkeleton />
      ) : error ? (
        <ReportErrorState message={error} onRetry={() => void loadSeries()} />
      ) : (
        <Flex vertical gap={16}>
          {data && !data.meta.min_sprints_met && (
            <Alert
              type="info"
              showIcon
              message={
                data.meta.bucket === 'phase'
                  ? t('velocityMinPhasesTitle', {
                      defaultValue: 'Need more phases',
                    })
                  : t('velocityMinSprintsTitle', {
                      defaultValue: 'Need more completed sprints',
                    })
              }
              description={
                data.meta.bucket === 'phase'
                  ? t('velocityMinPhasesDescription', {
                      defaultValue:
                        'Velocity trends are most useful with at least 2 phases that have tasks. Add phases or widen filters.',
                    })
                  : t('velocityMinSprintsDescription', {
                      defaultValue:
                        'Velocity trends are most useful with at least 2 completed sprints. Complete more sprints or widen filters.',
                    })
              }
            />
          )}

          {data && (
            <VelocityKpiTiles
              kpis={data.kpis}
              metricLabel={metricLabel}
              bucket={data.meta.bucket}
            />
          )}

          <ChartTableWrapper
            chartTitle={title}
            rowCount={data?.series.length}
            chart={
              <VelocityChart
                ref={chartRef}
                series={data?.series ?? []}
                averageLine={data?.average_line ?? []}
                trendLine={null}
                viewBy={DEFAULT_VIEW_BY}
                bucket={data?.meta.bucket}
              />
            }
            table={
              <VelocityTable series={data?.series ?? []} bucket={data?.meta.bucket} />
            }
          />
        </Flex>
      )}

    </ReportPageShell>
  );
};

export default VelocityPage;
