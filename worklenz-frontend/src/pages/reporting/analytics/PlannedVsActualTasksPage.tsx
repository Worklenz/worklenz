import { useScopedAnalyticsSeriesData } from '@/hooks/useScopedAnalyticsSeriesData';
import { useLatestAnalyticsSeriesRequest } from '@/hooks/useLatestAnalyticsSeriesRequest';
import { useScopedAnalyticsProjectSeed } from '@/hooks/useScopedAnalyticsProjectSeed';
import { areAnalyticsProjectResponsesComplete, useAnalyticsProjectOptionsLoader } from '@/hooks/useAnalyticsProjectOptionsLoader';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flex, Space, Typography, message, theme } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_analytics_report_export } from '@/shared/worklenz-analytics-events';
import dayjs from 'dayjs';
import {
  downloadAnalyticsBrandedPdf,
  resolveAnalyticsPdfLogoUrl,
} from '@/lib/reporting/analytics-branded-pdf';
import { buildAnalyticsPdfFilterDetails } from '@/lib/reporting/analytics-pdf-filter-details';
import {
  formatVarianceDaysLabel,
  overdueCountColor,
  varianceDaysColor,
} from '@/lib/reporting/analytics-table-value-colors';

import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { analyticsPlannedVsActualTasksApiService } from '@/api/reporting/analytics-planned-vs-actual-tasks.api.service';
import { getTeamMembers } from '@/features/team-members/team-members.slice';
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
import {
  PvaTasksChart,
  type PvaTasksChartHandle,
} from '@/components/reporting/analytics/planned-vs-actual-tasks/PvaTasksChart';
import { PvaTasksKpiTiles } from '@/components/reporting/analytics/planned-vs-actual-tasks/PvaTasksKpiTiles';
import { PvaTasksTable } from '@/components/reporting/analytics/planned-vs-actual-tasks/PvaTasksTable';
import { useAnalyticsReportTemplates } from '@/hooks/useAnalyticsReportTemplates';
import {
  usePersistedAnalyticsFilters,
} from '@/hooks/usePersistedAnalyticsFilters';
import { applyCommonAnalyticsTemplateFilters } from '@/lib/reporting/analytics-template-filters';
import {
  getAnalyticsDashboardPermissions,
  resolveAnalyticsActorRole,
} from '@/lib/reporting/analytics-permissions';
import {
  DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT,
  latestUpdatedOptionIds,
  latestUpdatedProjectIds,
  resolveAnalyticsDisplayProjects,
} from '@/lib/reporting/analytics-chart-projects';
import { buildAnalyticsScheduleFilters } from '@/lib/reporting/analytics-schedule-filters';
import { analyticsDisplayText } from '@/lib/reporting/analytics-display-text';
import { downloadBlob, downloadText } from '@/lib/reporting/download-file';
import { BOUNDED_ANALYTICS_DATE_PRESETS, resolveAnalyticsDateBounds } from '@/utils/date-presets';
import type {
  PlannedVsActualTasksFilters,
  PlannedVsActualTasksSeriesResponse,
} from '@/types/reporting/analytics-planned-vs-actual-tasks.types';
import type { AnalyticsReportTemplate } from '@/types/reporting/analytics-velocity.types';
import type { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

const { Text } = Typography;

export interface PlannedVsActualTasksPageProps {
  customTemplateId?: string;
  customTemplateName?: string;
}

const PlannedVsActualTasksPage: React.FC<PlannedVsActualTasksPageProps> = ({
  customTemplateId,
  customTemplateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const baseTitle = t('plannedVsActualTasks', { defaultValue: 'Planned vs Actual: Tasks' });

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
    selectedTeamIds,
    setSelectedTeamIds,
    selectedMemberIds,
    setSelectedMemberIds,
    hasRestoredFilters,
  } = usePersistedAnalyticsFilters({
    reportKind: 'planned-vs-actual-tasks',
    customTemplateId,
  });
  const [projectOptions, setProjectOptions] = useState<FilterOption[]>([]);
  const [teamOptions, setTeamOptions] = useState<FilterOption[]>([]);
  const [filtersLoading, setFiltersLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chartRef = useRef<PvaTasksChartHandle>(null);
  /** Tracks team keys we already seeded with the latest-20 project default. */
  const projectOptionsScope = JSON.stringify([session?.team_id, session?.id, customTemplateId]);
  const seededProjectsForTeamsRef = useScopedAnalyticsProjectSeed(projectOptionsScope);
  const hasSelection = selectedProjectIds.length > 0 || selectedTeamIds.length > 0;
  const skipDefaultTemplate = hasRestoredFilters;

  const applyTemplateFilters = useCallback((template: AnalyticsReportTemplate) => {
    applyCommonAnalyticsTemplateFilters(template.filters_json, {
      setSelectedProjectIds,
      setSelectedMemberIds,
      setSelectedTeamIds,
      setDateFilter,
    });
  }, [setSelectedProjectIds, setSelectedMemberIds, setSelectedTeamIds, setDateFilter]);

  const dateBounds = useMemo(
    () => resolveAnalyticsDateBounds(datePreset, customRange),
    [datePreset, customRange]
  );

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
    reportKind: 'planned-vs-actual-tasks',
    customTemplateId,
    onApply: applyTemplateFilters,
    skipDefaultTemplate,
    wasRestored: hasRestoredFilters,
    getFilters: () =>
      buildAnalyticsScheduleFilters({
        selectedProjectIds,
        projectOptionsCount: projectOptions.length,
        selectedMemberIds,
        selectedTeamIds,
        datePreset,
        dateFrom: dateBounds.date_from,
        dateTo: dateBounds.date_to,
        forceLiveProjectScope: true,
        extra: { custom_range: customRange },
      }),
  });

  const title = (isCustomTemplateView && customTemplateName?.trim()) || baseTitle;
  useDocumentTitle(title);

  const memberOptions: FilterOption[] = useMemo(() => {
    const list = (teamMembersState?.data ?? []) as ITeamMemberViewModel[];
    return list
      .filter(m => m.id)
      .map(m => ({
        value: String(m.id),
        label: m.name || m.email || String(m.id),
      }));
  }, [teamMembersState]);

  const defaultTeamIds = useMemo(() => {
    const id = session?.team_id ? String(session.team_id) : teamOptions[0]?.value;
    return id ? [id] : [];
  }, [session?.team_id, teamOptions]);

  // Load the full team set for KPIs / table.
  // Projects selection only scopes the bar chart (latest 20 by default).
  // Date range keeps projects whose effective span overlaps the selected range
  // (start_date ?? created_at → end_date ?? updated_at).
  const filters: PlannedVsActualTasksFilters = useMemo(
    () => ({
      project_ids: [],
      team_ids: selectedTeamIds,
      member_ids: selectedMemberIds,
      date_from: dateBounds.date_from,
      date_to: dateBounds.date_to,
    }),
    [selectedTeamIds, selectedMemberIds, dateBounds]
  );

  const loadTeams = useCallback(async () => {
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
      setTeamOptions(teams);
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
      const projects: FilterOption[] = [];
      const projectsWithUpdatedAt: Array<{ id: string; updated_at?: string | null }> = [];
      const seen = new Set<string>();
      projectResponses.forEach(res => {
        if (res.done && Array.isArray(res.body)) {
          (
            res.body as Array<{ id: string; name: string; updated_at?: string | null }>
          ).forEach(project => {
            if (!seen.has(project.id)) {
              seen.add(project.id);
              projects.push({ value: project.id, label: analyticsDisplayText(project.name) });
              projectsWithUpdatedAt.push({
                id: project.id,
                updated_at: project.updated_at ?? null,
              });
            }
          });
        }
      });
      setProjectOptions(projects);

      const teamKey = [...teamIds].sort().join(',');
      setAutomaticProjectIds(prev => {
        const allowed = new Set(projects.map(p => p.value));
        const kept = prev.filter(id => allowed.has(id));
        if (kept.length > 0) {
          seededProjectsForTeamsRef.current = teamKey;
          return kept;
        }
        if (seededProjectsForTeamsRef.current === teamKey) return kept;
        const topIds = latestUpdatedOptionIds(projectsWithUpdatedAt).filter(id =>
          allowed.has(id)
        );
        seededProjectsForTeamsRef.current = teamKey;
        return topIds;
      });
    } catch {
      // Preserve existing selections and options when a team request fails.
    }
  }, [seededProjectsForTeamsRef]);

  const seriesRequestKey = JSON.stringify([projectOptionsScope, filters]);
  const { data, matchingData, setData } = useScopedAnalyticsSeriesData<PlannedVsActualTasksSeriesResponse>(projectOptionsScope, seriesRequestKey);
  const beginSeriesRequest = useLatestAnalyticsSeriesRequest(seriesRequestKey);

  const loadSeries = useCallback(async () => {
    const isCurrent = beginSeriesRequest();
    if (!hasSelection) {
      setLoading(false);
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await analyticsPlannedVsActualTasksApiService.getSeries(filters);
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
  }, [filters, hasSelection, t, beginSeriesRequest, setData]);

  useEffect(() => {
    void loadTeams();
  }, [loadTeams]);

  useAnalyticsProjectOptionsLoader(
    selectedTeamIds,
    projectOptionsScope,
    loadProjectsForTeams
  );

  useEffect(() => {
    void loadSeries();
  }, [loadSeries]);

  // Default project filter: latest updated 20 (once per team selection).
  useEffect(() => {
    const teamKey = [...selectedTeamIds].sort().join(',');
    if (matchingData?.projects?.length) {
      // Fallback when overview/projects load is discarded — keep the filter list usable.
      setProjectOptions(prev => {
        if (prev.length > 0) return prev;
        const seen = new Set<string>();
        const options: FilterOption[] = [];
        for (const project of matchingData.projects) {
          if (!project.project_id || seen.has(project.project_id)) continue;
          seen.add(project.project_id);
          options.push({
            value: project.project_id,
            label: project.project_name || project.project_id,
          });
        }
        return options;
      });
    }
    if (selectedProjectIds.length > 0) {
      seededProjectsForTeamsRef.current = teamKey;
      return;
    }
    if (!matchingData?.projects?.length) return;
    if (seededProjectsForTeamsRef.current === teamKey) return;

    const topIds = latestUpdatedProjectIds(matchingData.projects);
    if (topIds.length === 0) return;
    seededProjectsForTeamsRef.current = teamKey;
    setAutomaticProjectIds(topIds);
  }, [matchingData, selectedProjectIds.length, selectedTeamIds, seededProjectsForTeamsRef, setAutomaticProjectIds]);

  const handleExport = async (format: AnalyticsExportFormat) => {
    if (!data) return;
    setExporting(true);
    try {
      const stamp = dayjs().format('YYYY-MM-DD');
      if (format === 'csv') {
        const blob = await analyticsPlannedVsActualTasksApiService.exportCsv(filters);
        downloadBlob(blob, `planned-vs-actual-tasks-${stamp}.csv`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-tasks', format });
        return;
      }
      if (format === 'png') {
        const png = chartRef.current?.toPngDataUrl();
        if (!png) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        const res = await fetch(png);
        downloadBlob(await res.blob(), `planned-vs-actual-tasks-${stamp}.png`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-tasks', format });
        return;
      }
      if (format === 'svg') {
        const svg = chartRef.current?.toSvgMarkup();
        if (!svg) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        downloadText(svg, `planned-vs-actual-tasks-${stamp}.svg`, 'image/svg+xml');
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-tasks', format });
        return;
      }
      if (format === 'pdf') {
        const png = chartRef.current?.toPngDataUrl();
        await downloadAnalyticsBrandedPdf({
          title,
          filename: `planned-vs-actual-tasks-${stamp}.pdf`,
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
          chartTitle: baseTitle,
          tableRows: [
            ['Project', 'Planned', 'Completed', 'Overdue', 'Variance'],
            ...data.projects.map(row => [
              row.project_name,
              String(row.planned),
              String(row.completed),
              String(row.overdue),
              formatVarianceDaysLabel(row.variance_days),
            ]),
          ],
          tableCellColors: [
            [null, null, null, null, null],
            ...data.projects.map(row => [
              null,
              null,
              null,
              overdueCountColor(row.overdue),
              varianceDaysColor(row.variance_days),
            ]),
          ],
          kpis: [
            {
              label: t('pvaTasksStatPlanned', { defaultValue: 'Planned tasks' }),
              value: String(data.kpis.planned),
              tone: '#1890ff',
            },
            {
              label: t('pvaTasksStatCompleted', { defaultValue: 'Completed' }),
              value: String(data.kpis.completed),
              tone: '#52c41a',
            },
            {
              label: t('pvaTasksStatOverdue', { defaultValue: 'Overdue' }),
              value: String(data.kpis.overdue),
              tone: '#ff4d4f',
            },
            {
              label: t('pvaTasksStatAvgVariance', { defaultValue: 'Avg variance' }),
              value: `${data.kpis.avg_variance_days}d`,
              tone: '#faad14',
            },
          ],
        });
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-tasks', format });
      }
    } catch {
      message.error(t('exportFailed', { defaultValue: 'Export failed' }));
    } finally {
      setExporting(false);
    }
  };

  const isSelectAllProjects =
    projectOptions.length > 0 && selectedProjectIds.length >= projectOptions.length;

  // Bar chart only: latest 20 by default; all after Select all / custom picks.
  const barChartProjects = useMemo(() => {
    if (!data?.projects?.length) return [];
    return resolveAnalyticsDisplayProjects(data.projects, {
      selectedProjectIds,
      projectOptionsCount: projectOptions.length,
      limit: DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT,
    });
  }, [data?.projects, selectedProjectIds, projectOptions.length]);

  const chartProjectIds = useMemo(
    () => barChartProjects.map(p => p.project_id),
    [barChartProjects]
  );

  const filterBar = (
    <Flex gap={8} wrap="wrap" align="center" style={{ width: '100%' }}>
      <AnalyticsFilterBar
        projectOptions={projectOptions}
        selectedProjectIds={selectedProjectIds}
        onProjectsChange={setSelectedProjectIds}
        indicatedProjectIds={chartProjectIds}
        memberOptions={memberOptions}
        selectedMemberIds={selectedMemberIds}
        onMembersChange={setSelectedMemberIds}
        teamOptions={teamOptions}
        selectedTeamIds={selectedTeamIds}
        onTeamsChange={setSelectedTeamIds}
        defaultTeamIds={defaultTeamIds}
        datePreset={datePreset}
        customRange={customRange}
        onDateChange={setDateFilter}
        availableDatePresets={BOUNDED_ANALYTICS_DATE_PRESETS}
        loading={filtersLoading}
      />
    </Flex>
  );

  let body: React.ReactNode;
  if (!hasSelection) {
    body = (
      <ReportEmptyState
        title={t('pvaTasksNoSelectionTitle', { defaultValue: 'Select projects or teams' })}
        description={t('pvaTasksNoSelectionDescription', {
          defaultValue:
            'Choose one or more projects (or a team) to compare planned vs actual tasks.',
        })}
      />
    );
  } else if (loading && !data) {
    body = <ReportLoadingSkeleton />;
  } else if (error) {
    body = <ReportErrorState message={error} onRetry={() => void loadSeries()} />;
  } else if (data) {
    body = (
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <PvaTasksKpiTiles kpis={data.kpis} />
        <ChartTableWrapper
          chartTitle={title}
          rowCount={data.projects.length}
          chart={
            <>
              {!isSelectAllProjects &&
                data.projects.length > DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT && (
                  <Text
                    type="secondary"
                    style={{ display: 'block', marginBottom: 8, fontSize: 12 }}
                  >
                    {t('phBarChartLatestNote', {
                      defaultValue:
                        'Showing the latest updated {{count}} projects in this graph. Select all projects to show every project.',
                      count: Math.min(
                        DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT,
                        barChartProjects.length
                      ),
                    })}
                  </Text>
                )}
              <PvaTasksChart ref={chartRef} projects={barChartProjects} />
            </>
          }
          table={<PvaTasksTable projects={data.projects} loading={loading} />}
        />
        {data.projects.length === 0 && (
          <Text type="secondary" style={{ color: token.colorTextSecondary }}>
            {t('pvaTasksChartEmpty', { defaultValue: 'No projects match these filters.' })}
          </Text>
        )}
      </Space>
    );
  } else {
    body = <ReportLoadingSkeleton />;
  }

  return (
    <ReportPageShell
      title={title}
      filters={filterBar}
      onExport={handleExport}
      exportLoading={exporting}
      exportDisabled={!data || data.projects.length === 0}
      schedule={{
        reportKind: 'planned-vs-actual-tasks',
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
            forceLiveProjectScope: true,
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
            saveDisabled={!hasSelection}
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
      {body}
    </ReportPageShell>
  );
};

export default PlannedVsActualTasksPage;
