import { useScopedAnalyticsSeriesData } from '@/hooks/useScopedAnalyticsSeriesData';
import { useLatestAnalyticsSeriesRequest } from '@/hooks/useLatestAnalyticsSeriesRequest';
import { useScopedAnalyticsProjectSeed } from '@/hooks/useScopedAnalyticsProjectSeed';
import { areAnalyticsProjectResponsesComplete, useAnalyticsProjectOptionsLoader } from '@/hooks/useAnalyticsProjectOptionsLoader';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Flex, Space, Typography, message, theme } from '@/shared/antd-imports';
import { MetricCalcHint } from '@/components/reporting/analytics/MetricCalcHint';
import { useTranslation } from 'react-i18next';
import { useMixpanelTracking } from '@/hooks/useMixpanelTracking';
import { evt_analytics_report_export } from '@/shared/worklenz-analytics-events';
import dayjs from 'dayjs';
import {
  downloadAnalyticsBrandedPdf,
  resolveAnalyticsPdfLogoUrl,
} from '@/lib/reporting/analytics-branded-pdf';
import { buildAnalyticsPdfFilterDetails } from '@/lib/reporting/analytics-pdf-filter-details';

import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { analyticsProjectHealthApiService } from '@/api/reporting/analytics-project-health.api.service';
import { fetchProjectHealth } from '@/features/projects/lookups/projectHealth/projectHealthSlice';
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
  ProjectHealthChart,
  type ProjectHealthChartHandle,
} from '@/components/reporting/analytics/project-health/ProjectHealthChart';
import {
  ProjectHealthDonutChart,
  type ProjectHealthDonutChartHandle,
} from '@/components/reporting/analytics/project-health/ProjectHealthDonutChart';
import { ProjectHealthKpiTiles } from '@/components/reporting/analytics/project-health/ProjectHealthKpiTiles';
import { ProjectHealthTable } from '@/components/reporting/analytics/project-health/ProjectHealthTable';
import { useAnalyticsReportTemplates } from '@/hooks/useAnalyticsReportTemplates';
import {
  usePersistedAnalyticsFilters,
} from '@/hooks/usePersistedAnalyticsFilters';
import { applyCommonAnalyticsTemplateFilters } from '@/lib/reporting/analytics-template-filters';
import { buildAnalyticsScheduleFilters } from '@/lib/reporting/analytics-schedule-filters';
import {
  getAnalyticsDashboardPermissions,
  resolveAnalyticsActorRole,
} from '@/lib/reporting/analytics-permissions';
import {
  DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT,
  latestUpdatedOptionIds,
  latestUpdatedProjectIds,
  sortProjectsByUpdatedAtDesc,
} from '@/lib/reporting/analytics-chart-projects';
import { analyticsDisplayText } from '@/lib/reporting/analytics-display-text';
import { downloadBlob, downloadText } from '@/lib/reporting/download-file';
import { BOUNDED_ANALYTICS_DATE_PRESETS, resolveAnalyticsDateBounds } from '@/utils/date-presets';
import type {
  ProjectHealthFilters,
  ProjectHealthSeriesResponse,
} from '@/types/reporting/analytics-project-health.types';
import type { AnalyticsReportTemplate } from '@/types/reporting/analytics-velocity.types';
import type { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

const { Text } = Typography;

export interface ProjectHealthPageProps {
  customTemplateId?: string;
  customTemplateName?: string;
}

const ProjectHealthPage: React.FC<ProjectHealthPageProps> = ({
  customTemplateId,
  customTemplateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const baseTitle = t('projectHealth', { defaultValue: 'Project Health' });

  const authService = useAuthService();
  const session = authService.getCurrentSession();
  const permissions = getAnalyticsDashboardPermissions({
    role: resolveAnalyticsActorRole(session),
    userId: session?.id,
  });
  const teamMembersState = useAppSelector(state => state.teamMembersReducer.teamMembers);
  const teamsList = useAppSelector(state => state.teamReducer.teamsList);
  const { projectHealths } = useAppSelector(state => state.projectHealthReducer);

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
    selectedHealthIds,
    setSelectedHealthIds,
    selectedMemberIds,
    setSelectedMemberIds,
    hasRestoredFilters,
  } = usePersistedAnalyticsFilters({
    reportKind: 'project-health',
    customTemplateId,
  });
  const [projectOptions, setProjectOptions] = useState<FilterOption[]>([]);
  const [teamOptions, setTeamOptions] = useState<FilterOption[]>([]);
  const [filtersLoading, setFiltersLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * When set, Progress & budget is narrowed to these ids (user Projects pick).
   * Cleared whenever the filtered series changes so the bar tracks table/donut.
   */
  const [barProjectOverrideIds, setBarProjectOverrideIds] = useState<string[] | null>(null);

  const chartRef = useRef<ProjectHealthChartHandle>(null);
  const donutRef = useRef<ProjectHealthDonutChartHandle>(null);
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
      setSelectedHealthIds,
      setDateFilter,
    });
  }, [
    setSelectedProjectIds,
    setSelectedMemberIds,
    setSelectedTeamIds,
    setSelectedHealthIds,
    setDateFilter,
  ]);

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
    reportKind: 'project-health',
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
        selectedHealthIds,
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

  const healthOptions: FilterOption[] = useMemo(
    () =>
      projectHealths.map(h => ({
        value: h.id,
        label: h.name,
      })),
    [projectHealths]
  );

  /** Session/default team — Clear restores this so project options stay available. */
  const defaultTeamIds = useMemo(() => {
    const id = session?.team_id ? String(session.team_id) : teamOptions[0]?.value;
    return id ? [id] : [];
  }, [session?.team_id, teamOptions]);

  // Load the full team set for KPIs / health donut / table.
  // Projects selection only scopes the Progress & budget bar chart (latest 20 by default).
  // Date range keeps projects whose effective span overlaps the selected range
  // (start_date ?? created_at → end_date ?? updated_at).
  const filters: ProjectHealthFilters = useMemo(
    () => ({
      project_ids: [],
      team_ids: selectedTeamIds,
      health_ids: selectedHealthIds,
      member_ids: selectedMemberIds,
      date_from: dateBounds.date_from,
      date_to: dateBounds.date_to,
    }),
    [selectedTeamIds, selectedHealthIds, selectedMemberIds, dateBounds]
  );

  const loadTeams = useCallback(async () => {
    setFiltersLoading(true);
    try {
      if (!projectHealths.length) {
        void dispatch(fetchProjectHealth());
      }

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
  }, [dispatch, projectHealths.length, session?.team_id, t]);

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
            if (!project?.id || seen.has(project.id)) return;
            seen.add(project.id);
            let label = project.name || project.id;
            try {
              label = analyticsDisplayText(project.name) || label;
            } catch {
              // Keep the raw name if entity decoding fails for an outlier row.
            }
            projects.push({ value: project.id, label });
            projectsWithUpdatedAt.push({
              id: project.id,
              updated_at: project.updated_at ?? null,
            });
          });
        }
      });
      // Prefer the full overview list over any smaller series fallback.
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
  }, [seededProjectsForTeamsRef, setAutomaticProjectIds]);

  const seriesRequestKey = JSON.stringify([projectOptionsScope, filters]);
  const { data, matchingData, setData } = useScopedAnalyticsSeriesData<ProjectHealthSeriesResponse>(projectOptionsScope, seriesRequestKey);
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
      const res = await analyticsProjectHealthApiService.getSeries(filters);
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

  // Drop manual Projects override on every series-filter change (date/health/members/teams),
  // even when the resulting project id set is unchanged — otherwise the bar stays stuck
  // on a prior single-project pick while the table/donut show the full series.
  useEffect(() => {
    setBarProjectOverrideIds(null);
  }, [seriesRequestKey]);

  useEffect(() => {
    if (!matchingData?.projects?.length) return;
    const topIds = latestUpdatedProjectIds(matchingData.projects);
    if (topIds.length === 0) return;
    const seriesProjectKey = matchingData.projects
      .map(project => project.project_id)
      .sort()
      .join(',');
    seededProjectsForTeamsRef.current = seriesProjectKey;
    setAutomaticProjectIds(topIds);
    // Fallback: keep the Projects filter populated even if the overview/projects
    // request was discarded by a stale loader race — series rows already carry names.
    setProjectOptions(prev => {
      if (prev.length > 0) return prev;
      const seen = new Set<string>();
      const options: FilterOption[] = [];
      for (const project of matchingData.projects) {
        if (!project.project_id || seen.has(project.project_id)) continue;
        seen.add(project.project_id);
        options.push({ value: project.project_id, label: project.project_name || project.project_id });
      }
      return options;
    });
  }, [matchingData, seededProjectsForTeamsRef, setAutomaticProjectIds]);
  const handleExport = async (format: AnalyticsExportFormat) => {
    if (!data) return;
    setExporting(true);
    try {
      const stamp = dayjs().format('YYYY-MM-DD');
      if (format === 'csv') {
        const blob = await analyticsProjectHealthApiService.exportCsv(filters);
        downloadBlob(blob, `project-health-${stamp}.csv`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'project-health', format });
        return;
      }
      if (format === 'png') {
        const png = chartRef.current?.toPngDataUrl();
        if (!png) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        const res = await fetch(png);
        downloadBlob(await res.blob(), `project-health-${stamp}.png`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'project-health', format });
        return;
      }
      if (format === 'svg') {
        const svg = chartRef.current?.toSvgMarkup();
        if (!svg) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        downloadText(svg, `project-health-${stamp}.svg`, 'image/svg+xml');
        trackMixpanelEvent(evt_analytics_report_export, { report: 'project-health', format });
        return;
      }
      if (format === 'pdf') {
        const png = chartRef.current?.toPngDataUrl();
        const donutPng = (await donutRef.current?.toPngDataUrl()) ?? null;
        await downloadAnalyticsBrandedPdf({
          title,
          filename: `project-health-${stamp}.pdf`,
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
            selectedHealthIds,
            forceLiveProjectScope: true,
          }),
          chartPngDataUrl: png,
          secondaryChartPngDataUrl: donutPng,
          chartTitle: t('phProgressBudgetTitle', { defaultValue: 'Progress & budget' }),
          secondaryChartTitle: t('phDonutTitle', { defaultValue: 'Health status' }),
          tableRows: [
            ['Project', 'Health', 'Progress %', 'Open', 'Overdue'],
            ...data.projects.map(row => [
              row.project_name,
              row.health_name,
              String(row.progress_pct),
              String(row.open_tasks),
              String(row.overdue_tasks),
            ]),
          ],
          kpis: [
            {
              label: t('statOnTrack', { defaultValue: 'On track' }),
              value: String(data.kpis.on_track),
              sub: t('statProjects', { defaultValue: 'projects' }),
              tone: '#52c41a',
            },
            {
              label: t('statAtRisk', { defaultValue: 'At risk' }),
              value: String(data.kpis.at_risk),
              sub: t('statProjects', { defaultValue: 'projects' }),
              tone: '#faad14',
            },
            {
              label: t('statOffTrack', { defaultValue: 'Off track' }),
              value: String(data.kpis.off_track),
              sub: t('statProjects', { defaultValue: 'projects' }),
              tone: '#ff4d4f',
            },
            {
              label: t('statOverdueTasks', { defaultValue: 'Overdue tasks' }),
              value: String(data.kpis.overdue_tasks),
              sub: t('statAcrossSelection', { defaultValue: 'across selection' }),
              tone: '#1890ff',
            },
          ],
        });
        trackMixpanelEvent(evt_analytics_report_export, { report: 'project-health', format });
      }
    } catch {
      message.error(t('exportFailed', { defaultValue: 'Export failed' }));
    } finally {
      setExporting(false);
    }
  };

  // Progress & budget: same filtered series as the table by default (latest 20).
  // Only narrow when the user picks Projects after the latest series load.
  const isSelectAllProjects =
    projectOptions.length > 0 && selectedProjectIds.length >= projectOptions.length;

  const barChartProjects = useMemo(() => {
    if (!data?.projects?.length) return [];
    const sorted = sortProjectsByUpdatedAtDesc(data.projects);
    if (barProjectOverrideIds && barProjectOverrideIds.length > 0 && !isSelectAllProjects) {
      const selected = new Set(barProjectOverrideIds);
      const filtered = sorted.filter(project => selected.has(project.project_id));
      if (filtered.length > 0) return filtered;
    }
    return sorted.slice(0, DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT);
  }, [data?.projects, barProjectOverrideIds, isSelectAllProjects]);

  const chartProjectIds = useMemo(
    () => barChartProjects.map(p => p.project_id),
    [barChartProjects]
  );

  const handleProjectsChange = useCallback(
    (ids: string[]) => {
      setSelectedProjectIds(ids);
      const isSelectAll =
        projectOptions.length > 0 && ids.length >= projectOptions.length;
      setBarProjectOverrideIds(ids.length === 0 || isSelectAll ? null : ids);
    },
    [projectOptions.length, setSelectedProjectIds]
  );

  const filterBar = (
    <Flex gap={8} wrap="wrap" align="center" style={{ width: '100%' }}>
      <AnalyticsFilterBar
        projectOptions={projectOptions}
        selectedProjectIds={selectedProjectIds}
        onProjectsChange={handleProjectsChange}
        indicatedProjectIds={chartProjectIds}
        memberOptions={memberOptions}
        selectedMemberIds={selectedMemberIds}
        onMembersChange={setSelectedMemberIds}
        teamOptions={teamOptions}
        selectedTeamIds={selectedTeamIds}
        onTeamsChange={setSelectedTeamIds}
        defaultTeamIds={defaultTeamIds}
        statusOptions={healthOptions}
        selectedStatusIds={selectedHealthIds}
        onStatusesChange={setSelectedHealthIds}
        statusFilterLabel={t('filterHealth', { defaultValue: 'Health' })}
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
        title={t('phNoSelectionTitle', { defaultValue: 'Select projects or teams' })}
        description={t('phNoSelectionDescription', {
          defaultValue: 'Choose one or more projects (or a team) to view project health.',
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
        <ProjectHealthKpiTiles kpis={data.kpis} />
        <ChartTableWrapper
          chartTitle={title}
          rowCount={data.projects.length}
          chart={
            <Flex gap={16} wrap="wrap" align="stretch" style={{ width: '100%' }}>
              <div style={{ flex: '3 1 420px', minWidth: 280 }}>
                <Flex align="center" gap={6} style={{ marginBottom: 4 }}>
                  <Text strong style={{ fontSize: 14 }}>
                    {t('phProgressBudgetTitle', { defaultValue: 'Progress & budget' })}
                  </Text>
                  <MetricCalcHint
                    title={t('phCalcProgressBudget', {
                      defaultValue:
                        'Progress % = completed tasks ÷ total tasks. Budget used % = (task fixed costs + logged time cost) ÷ project budget.',
                    })}
                    color={token.colorTextSecondary}
                  />
                </Flex>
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
                <ProjectHealthChart
                  key={chartProjectIds.join('|') || 'empty'}
                  ref={chartRef}
                  projects={barChartProjects}
                />
              </div>
              <div style={{ flex: '1 1 200px', minWidth: 200, maxWidth: 320 }}>
                <ProjectHealthDonutChart ref={donutRef} kpis={data.kpis} />
              </div>
            </Flex>
          }
          table={<ProjectHealthTable projects={data.projects} loading={loading} />}
        />
        {data.projects.length === 0 && (
          <Text type="secondary" style={{ color: token.colorTextSecondary }}>
            {t('phChartEmpty', { defaultValue: 'No projects match these filters.' })}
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
      allTimeLabel
      filters={filterBar}
      onExport={handleExport}
      exportLoading={exporting}
      exportDisabled={!data || data.projects.length === 0}
      schedule={{
        reportKind: 'project-health',
        reportName: title,
        templateId: customTemplateId,
        getFilters: () =>
          buildAnalyticsScheduleFilters({
            selectedProjectIds,
            projectOptionsCount: projectOptions.length,
            selectedMemberIds,
            selectedTeamIds,
            selectedHealthIds,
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

export default ProjectHealthPage;
