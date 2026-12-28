import { useLatestAnalyticsSeriesRequest } from '@/hooks/useLatestAnalyticsSeriesRequest';
import { useScopedAnalyticsSeriesData } from '@/hooks/useScopedAnalyticsSeriesData';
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
import { varianceDaysColor } from '@/lib/reporting/analytics-table-value-colors';

import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { analyticsPlannedVsActualMilestonesApiService } from '@/api/reporting/analytics-planned-vs-actual-milestones.api.service';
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
  PvaMilestonesChart,
  type PvaMilestonesChartHandle,
} from '@/components/reporting/analytics/planned-vs-actual-milestones/PvaMilestonesChart';
import { PvaMilestonesKpiTiles } from '@/components/reporting/analytics/planned-vs-actual-milestones/PvaMilestonesKpiTiles';
import { PvaMilestonesTable } from '@/components/reporting/analytics/planned-vs-actual-milestones/PvaMilestonesTable';
import { useAnalyticsReportTemplates } from '@/hooks/useAnalyticsReportTemplates';
import {
  usePersistedAnalyticsFilters,
} from '@/hooks/usePersistedAnalyticsFilters';
import { applyCommonAnalyticsTemplateFilters } from '@/lib/reporting/analytics-template-filters';
import {
  getAnalyticsDashboardPermissions,
  resolveAnalyticsActorRole,
} from '@/lib/reporting/analytics-permissions';
import { buildAnalyticsScheduleFilters } from '@/lib/reporting/analytics-schedule-filters';
import { analyticsDisplayText } from '@/lib/reporting/analytics-display-text';
import { downloadBlob, downloadText } from '@/lib/reporting/download-file';
import { BOUNDED_ANALYTICS_DATE_PRESETS, resolveAnalyticsDateBounds } from '@/utils/date-presets';
import type {
  PlannedVsActualMilestonesFilters,
  PlannedVsActualMilestonesSeriesResponse,
} from '@/types/reporting/analytics-planned-vs-actual-milestones.types';
import type { AnalyticsReportTemplate } from '@/types/reporting/analytics-velocity.types';
import type { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

const { Text } = Typography;

export interface PlannedVsActualMilestonesPageProps {
  customTemplateId?: string;
  customTemplateName?: string;
}

const PlannedVsActualMilestonesPage: React.FC<PlannedVsActualMilestonesPageProps> = ({
  customTemplateId,
  customTemplateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { trackMixpanelEvent } = useMixpanelTracking();
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const baseTitle = t('plannedVsActualMilestones', {
    defaultValue: 'Planned vs Actual: Milestones',
  });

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
    reportKind: 'planned-vs-actual-milestones',
    customTemplateId,
  });
  const [projectOptions, setProjectOptions] = useState<FilterOption[]>([]);
  const [teamOptions, setTeamOptions] = useState<FilterOption[]>([]);
  const [filtersLoading, setFiltersLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chartRef = useRef<PvaMilestonesChartHandle>(null);
  /** Milestone chart is project-wise — require an explicit project before loading. */
  const hasProjectSelection = selectedProjectIds.length > 0;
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
    reportKind: 'planned-vs-actual-milestones',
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

  // Date range keeps milestones whose planned date falls in the selected range.
  const filters: PlannedVsActualMilestonesFilters = useMemo(
    () => ({
      project_ids: selectedProjectIds,
      team_ids: selectedTeamIds,
      member_ids: selectedMemberIds,
      date_from: dateBounds.date_from,
      date_to: dateBounds.date_to,
    }),
    [selectedProjectIds, selectedTeamIds, selectedMemberIds, dateBounds]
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
        return prev.filter(id => allowed.has(id));
      });
    } catch {
      // Preserve existing selections and options when a team request fails.
    }
  }, []);

  const seriesScope = JSON.stringify([session?.team_id, session?.id, customTemplateId]);
  const seriesRequestKey = JSON.stringify([seriesScope, filters]);
  const { data, setData } = useScopedAnalyticsSeriesData<PlannedVsActualMilestonesSeriesResponse>(seriesScope, seriesRequestKey);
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
      const res = await analyticsPlannedVsActualMilestonesApiService.getSeries(filters);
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
    void loadTeams();
  }, [loadTeams]);

  useAnalyticsProjectOptionsLoader(
    selectedTeamIds,
    JSON.stringify([session?.team_id, session?.id, customTemplateId]),
    loadProjectsForTeams
  );

  useEffect(() => {
    void loadSeries();
  }, [loadSeries]);

  // Fallback: populate Projects filter from series rows if overview/projects was discarded.
  useEffect(() => {
    if (!data?.projects?.length) return;
    setProjectOptions(prev => {
      if (prev.length > 0) return prev;
      const seen = new Set<string>();
      const options: FilterOption[] = [];
      for (const project of data.projects) {
        if (!project.project_id || seen.has(project.project_id)) continue;
        seen.add(project.project_id);
        options.push({
          value: project.project_id,
          label: project.project_name || project.project_id,
        });
      }
      return options;
    });
  }, [data]);

  const handleExport = async (format: AnalyticsExportFormat) => {
    if (!data) return;
    setExporting(true);
    try {
      const stamp = dayjs().format('YYYY-MM-DD');
      if (format === 'csv') {
        const blob = await analyticsPlannedVsActualMilestonesApiService.exportCsv(filters);
        downloadBlob(blob, `planned-vs-actual-milestones-${stamp}.csv`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-milestones', format });
        return;
      }
      if (format === 'png') {
        const png = chartRef.current?.toPngDataUrl();
        if (!png) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        const res = await fetch(png);
        downloadBlob(await res.blob(), `planned-vs-actual-milestones-${stamp}.png`);
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-milestones', format });
        return;
      }
      if (format === 'svg') {
        const svg = chartRef.current?.toSvgMarkup();
        if (!svg) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        downloadText(svg, `planned-vs-actual-milestones-${stamp}.svg`, 'image/svg+xml');
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-milestones', format });
        return;
      }
      if (format === 'pdf') {
        const png = chartRef.current?.toPngDataUrl();
        await downloadAnalyticsBrandedPdf({
          title,
          filename: `planned-vs-actual-milestones-${stamp}.pdf`,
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
            ['Milestone', 'Project', 'Planned', 'Actual', 'Variance'],
            ...data.milestones.map(row => [
              row.milestone_name,
              row.project_name,
              row.planned_date,
              row.actual_date ?? '',
              String(row.variance_days),
            ]),
          ],
          tableCellColors: [
            [null, null, null, null, null],
            ...data.milestones.map(row => [
              null,
              null,
              null,
              null,
              varianceDaysColor(row.variance_days),
            ]),
          ],
          kpis: [
            {
              label: t('pvaMsStatMilestones', { defaultValue: 'Milestones' }),
              value: String(data.kpis.milestones),
              tone: '#1890ff',
            },
            {
              label: t('pvaMsStatOnTime', { defaultValue: 'On time' }),
              value: String(data.kpis.on_time),
              tone: '#52c41a',
            },
            {
              label: t('pvaMsStatLate', { defaultValue: 'Late' }),
              value: String(data.kpis.late),
              tone: '#ff4d4f',
            },
            {
              label: t('pvaMsStatAvgSlip', { defaultValue: 'Avg slip' }),
              value: `${data.kpis.avg_slip_days}d`,
              tone: '#faad14',
            },
          ],
        });
        trackMixpanelEvent(evt_analytics_report_export, { report: 'planned-vs-actual-milestones', format });
      }
    } catch {
      message.error(t('exportFailed', { defaultValue: 'Export failed' }));
    } finally {
      setExporting(false);
    }
  };

  const milestonesFilters = (
    <AnalyticsFilterBar
      projectOptions={projectOptions}
      selectedProjectIds={selectedProjectIds}
      onProjectsChange={setSelectedProjectIds}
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
  );

  return (
    <ReportPageShell
      title={title}
      filters={milestonesFilters}
      onExport={hasProjectSelection ? handleExport : undefined}
      exportLoading={exporting}
      exportDisabled={!data || !hasProjectSelection || data.milestones.length === 0}
      schedule={{
        reportKind: 'planned-vs-actual-milestones',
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
        !isCustomTemplateView ? (
          <AnalyticsTemplateActions
            templates={templates}
            canShare={permissions.canShare}
            saveDisabled={!hasProjectSelection}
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
      {!hasProjectSelection ? (
        <Flex vertical gap={16} style={{ width: '100%' }}>
          <ReportEmptyState
            title={t('pvaMsNoSelectionTitle', {
              defaultValue: 'Select a project first',
            })}
            description={t('pvaMsNoSelectionDescription', {
              defaultValue:
                'Choose one or more projects with the Filter button above to compare planned vs actual milestone dates.',
            })}
          />
          <PvaMilestonesTable
            milestones={[]}
            emptyText={t('pvaMsNoSelectionTitle', {
              defaultValue: 'Select a project first',
            })}
          />
        </Flex>
      ) : loading && !data ? (
        <ReportLoadingSkeleton />
      ) : error ? (
        <ReportErrorState message={error} onRetry={() => void loadSeries()} />
      ) : data ? (
        <Space direction="vertical" size={16} style={{ width: '100%' }}>
          <PvaMilestonesKpiTiles kpis={data.kpis} />
          <ChartTableWrapper
            chartTitle={title}
            chart={<PvaMilestonesChart ref={chartRef} milestones={data.milestones} />}
            table={<PvaMilestonesTable milestones={data.milestones} loading={loading} />}
          />
          {data.milestones.length === 0 && (
            <Text type="secondary" style={{ color: token.colorTextSecondary }}>
              {t('pvaMsChartEmpty', { defaultValue: 'No milestones match these filters.' })}
            </Text>
          )}
        </Space>
      ) : (
        <ReportLoadingSkeleton />
      )}
    </ReportPageShell>
  );
};

export default PlannedVsActualMilestonesPage;
