import { useScopedAnalyticsSeriesData } from '@/hooks/useScopedAnalyticsSeriesData';
import { useLatestAnalyticsSeriesRequest } from '@/hooks/useLatestAnalyticsSeriesRequest';
import { useScopedAnalyticsProjectSeed } from '@/hooks/useScopedAnalyticsProjectSeed';
import { areAnalyticsProjectResponsesComplete, useAnalyticsProjectOptionsLoader } from '@/hooks/useAnalyticsProjectOptionsLoader';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Flex, Space, Typography, message, theme } from '@/shared/antd-imports';
import { useTranslation } from 'react-i18next';
import dayjs from 'dayjs';
import {
  downloadAnalyticsBrandedPdf,
  resolveAnalyticsPdfLogoUrl,
} from '@/lib/reporting/analytics-branded-pdf';
import { buildAnalyticsPdfFilterDetails } from '@/lib/reporting/analytics-pdf-filter-details';
import {
  budgetBurnPctColor,
  budgetRemainingColor,
  budgetSpentColor,
} from '@/lib/reporting/analytics-table-value-colors';

import { useDocumentTitle } from '@/hooks/useDoumentTItle';
import { useAppDispatch } from '@/hooks/useAppDispatch';
import { useAppSelector } from '@/hooks/useAppSelector';
import { useAuthService } from '@/hooks/useAuth';
import { reportingApiService } from '@/api/reporting/reporting.api.service';
import { currencyRatesApiService } from '@/api/settings/currency-rates/currency-rates.api.service';
import { fetchOrgConfig } from '@/features/org-config/org-config.slice';
import { analyticsBudgetTrackingApiService } from '@/api/reporting/analytics-budget-tracking.api.service';
import { currencyRatesApiService } from '@/api/settings/currency-rates/currency-rates.api.service';
import { fetchOrgConfig } from '@/features/org-config/org-config.slice';
import { getTeamMembers } from '@/features/team-members/team-members.slice';
import {
  buildBudgetTrackingCurrencyCsv,
  convertBudgetTrackingSeries,
  needsCurrencyConversion,
} from '@/lib/reporting/budget-tracking-currency';
import {
  computeBudgetTotals,
  formatMoney as fmtMoney,
  isRemainingNegative,
  moneyLines,
  overBudgetCurrencies,
} from '@/lib/reporting/budget-tracking-totals';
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
  BudgetTrackingChart,
  type BudgetTrackingChartHandle,
} from '@/components/reporting/analytics/budget-tracking/BudgetTrackingChart';
import { BudgetTrackingKpiTiles } from '@/components/reporting/analytics/budget-tracking/BudgetTrackingKpiTiles';
import { BudgetTrackingTable } from '@/components/reporting/analytics/budget-tracking/BudgetTrackingTable';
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
  projectsForAnalyticsChart,
} from '@/lib/reporting/analytics-chart-projects';
import {
  computeBudgetTotals,
  formatMoney as fmtMoney,
  perCurrencyLines,
  type RatesStatus,
} from '@/lib/reporting/budget-tracking-totals';
import { buildAnalyticsScheduleFilters } from '@/lib/reporting/analytics-schedule-filters';
import { downloadBlob, downloadText } from '@/lib/reporting/download-file';
import { analyticsDisplayText } from '@/lib/reporting/analytics-display-text';
import { BOUNDED_ANALYTICS_DATE_PRESETS, resolveAnalyticsDateBounds } from '@/utils/date-presets';
import type {
  BudgetTrackingFilters,
  BudgetTrackingKpis,
  BudgetTrackingSeriesResponse,
} from '@/types/reporting/analytics-budget-tracking.types';
import type { AnalyticsReportTemplate } from '@/types/reporting/analytics-velocity.types';
import type { ITeamMemberViewModel } from '@/types/teamMembers/teamMembersGetResponse.types';

const { Text } = Typography;

export interface BudgetTrackingPageProps {
  customTemplateId?: string;
  customTemplateName?: string;
}

interface CurrencyRatesResult {
  currency: string;
  retry: number;
  rates: Record<string, number> | null;
  error: string | null;
}

const BudgetTrackingPage: React.FC<BudgetTrackingPageProps> = ({
  customTemplateId,
  customTemplateName,
}) => {
  const { t } = useTranslation('reporting-analytics');
  const { token } = theme.useToken();
  const dispatch = useAppDispatch();
  const baseTitle = t('budgetTracking', { defaultValue: 'Budget Tracking' });

  const authService = useAuthService();
  const session = authService.getCurrentSession();
  const permissions = getAnalyticsDashboardPermissions({
    role: resolveAnalyticsActorRole(session),
    userId: session?.id,
  });
  const teamMembersState = useAppSelector(state => state.teamMembersReducer.teamMembers);
  const teamsList = useAppSelector(state => state.teamReducer.teamsList);
  const orgConfig = useAppSelector(state => state.orgConfigReducer);
  const baseCurrency = orgConfig.base_currency || 'USD';
  const isOrgConfigReady =
    orgConfig.isInitialized && !orgConfig.isLoading && !orgConfig.error;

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
    reportKind: 'budget-tracking',
    customTemplateId,
  });
  const [projectOptions, setProjectOptions] = useState<FilterOption[]>([]);
  const [teamOptions, setTeamOptions] = useState<FilterOption[]>([]);
  const [filtersLoading, setFiltersLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currencyRatesResult, setCurrencyRatesResult] = useState<CurrencyRatesResult | null>(null);
  const [currencyRatesRetry, setCurrencyRatesRetry] = useState(0);

  const chartRef = useRef<BudgetTrackingChartHandle>(null);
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
    reportKind: 'budget-tracking',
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

  // Date range keeps projects whose effective span overlaps the selected range
  // (start_date ?? created_at → end_date ?? updated_at).
  const filters: BudgetTrackingFilters = useMemo(
    () => ({
      project_ids: selectedProjectIds,
      team_ids: selectedTeamIds,
      member_ids: selectedMemberIds,
      date_from: dateBounds.date_from,
      date_to: dateBounds.date_to,
    }),
    [selectedProjectIds, selectedTeamIds, selectedMemberIds, dateBounds]
  );

  const seriesRequestKey = JSON.stringify([projectOptionsScope, filters]);
  const { data, matchingData, setData } = useScopedAnalyticsSeriesData<BudgetTrackingSeriesResponse>(projectOptionsScope, seriesRequestKey);
  const beginSeriesRequest = useLatestAnalyticsSeriesRequest(seriesRequestKey);

  const displayCurrency = baseCurrency.toUpperCase();
  const hasCurrentCurrencyRatesResult =
    currencyRatesResult?.currency === displayCurrency &&
    currencyRatesResult.retry === currencyRatesRetry;
  // Rates are only needed once the org config (base currency) has loaded and
  // at least one project uses a different currency.
  const ratesRequired = useMemo(
    () => isOrgConfigReady && !!matchingData && needsCurrencyConversion(matchingData, displayCurrency),
    [isOrgConfigReady, matchingData, displayCurrency]
  );
  const fetchedRates = hasCurrentCurrencyRatesResult ? currencyRatesResult.rates : null;
  const currencyRates = ratesRequired ? fetchedRates : isOrgConfigReady ? {} : null;
  const currencyRatesError =
    ratesRequired && hasCurrentCurrencyRatesResult ? currencyRatesResult.error : null;
  const currencyRatesLoading = ratesRequired && !hasCurrentCurrencyRatesResult;
  const convertedData = useMemo(
    () =>
      data
        ? computeBudgetTotals(data.projects, data.kpis, baseCurrency, exchangeRates, ratesStatus)
        : null,
    [isOrgConfigReady, matchingData, currencyRates, displayCurrency]
  );
  // Mixed currencies that cannot be converted (rates request failed, or a currency has no
  // rate): show the series as-is in each project's own currency with per-currency totals,
  // never a sum across currencies.
  const isUnconvertedFallback =
    isOrgConfigReady &&
    !!matchingData &&
    ratesRequired &&
    !convertedData &&
    !currencyRatesLoading &&
    (!!currencyRatesError || !!currencyRates);
  const reportData = convertedData ?? (isUnconvertedFallback ? matchingData : null);
  const totals = useMemo(
    () =>
      reportData ? computeBudgetTotals(reportData.projects, reportData.kpis, displayCurrency) : null,
    [reportData, displayCurrency]
  );
  const fallbackWarning = isUnconvertedFallback
    ? (currencyRatesError ??
      t('btCurrencyConversionUnavailable', {
        defaultValue: 'Some project currencies could not be converted to the organization currency.',
      }))
    : null;
  const mixedNoRatesText = t('btMixedNoRates', {
    defaultValue:
      'Exchange rates are unavailable, so totals are shown separately per currency instead of being added together.',
  });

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
        // Default: select the 20 most recently updated projects.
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
      const res = await analyticsBudgetTrackingApiService.getSeries(filters);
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
    if (!orgConfig.isInitialized && !orgConfig.isLoading) {
      void dispatch(fetchOrgConfig());
    }
  }, [dispatch, orgConfig.isInitialized, orgConfig.isLoading]);

  useEffect(() => {
    if (!ratesRequired) return;
    let isCurrent = true;
    currencyRatesApiService.getRates(displayCurrency)
      .then(res => {
        if (!isCurrent) return;
        if (res.done && res.body?.rates) {
          setCurrencyRatesResult({
            currency: displayCurrency,
            retry: currencyRatesRetry,
            rates: res.body.rates,
            error: null,
          });
        } else {
          setCurrencyRatesResult({
            currency: displayCurrency,
            retry: currencyRatesRetry,
            rates: null,
            error:
              res.message ||
              t('btCurrencyRatesUnavailable', {
                defaultValue: 'Exchange rates are unavailable. Please try again.',
              }),
          });
        }
      })
      .catch(() => {
        if (!isCurrent) return;
        setCurrencyRatesResult({
          currency: displayCurrency,
          retry: currencyRatesRetry,
          rates: null,
          error: t('btCurrencyRatesUnavailable', {
            defaultValue: 'Exchange rates are unavailable. Please try again.',
          }),
        });
      });

    return () => {
      isCurrent = false;
    };
  }, [ratesRequired, displayCurrency, currencyRatesRetry, t]);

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

  // Fallback seed from series data when overview projects had no updated_at yet.
  useEffect(() => {
    const teamKey = [...selectedTeamIds].sort().join(',');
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
    if (!isOrgConfigReady || !matchingData || !reportData || !totals) return;
    setExporting(true);
    try {
      const stamp = dayjs().format('YYYY-MM-DD');
      if (format === 'csv') {
        downloadText(
          buildBudgetTrackingCurrencyCsv(reportData, displayCurrency),
          `budget-tracking-${stamp}.csv`,
          'text/csv'
        );
        return;
      }
      if (format === 'png') {
        const png = chartRef.current?.toPngDataUrl();
        if (!png) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        const res = await fetch(png);
        downloadBlob(await res.blob(), `budget-tracking-${stamp}.png`);
        return;
      }
      if (format === 'svg') {
        const svg = chartRef.current?.toSvgMarkup();
        if (!svg) {
          message.warning(t('exportChartMissing', { defaultValue: 'Chart is not ready to export' }));
          return;
        }
        downloadText(svg, `budget-tracking-${stamp}.svg`, 'image/svg+xml');
        return;
      }
      if (format === 'pdf') {
        if (!totals) return;
        const pdfMoney = (field: 'total_budget' | 'spent' | 'remaining') =>
          totals.mode === 'single'
            ? fmtMoney(totals.kpis[field], totals.currency)
            : perCurrencyLines(totals.byCurrency, field).join(' + ');
        const pdfNotes = [
          missingCurrencies.length > 0 ? missingRatesText : null,
          totals.mode === 'per-currency' ? mixedNoRatesText : null,
        ].filter((n): n is string => Boolean(n));
        const png = chartRef.current?.toPngDataUrl();
        await downloadAnalyticsBrandedPdf({
          title,
          filename: `budget-tracking-${stamp}.pdf`,
          logoUrl: resolveAnalyticsPdfLogoUrl(teamsList, session?.team_id),
          filterDetails: [
            buildAnalyticsPdfFilterDetails({
              datePreset,
              customRange,
              dateFrom: dateBounds.date_from,
              dateTo: dateBounds.date_to,
              selectedProjectIds,
              projectOptionsCount: projectOptions.length,
              selectedTeamIds,
              selectedMemberIds,
            }),
            totals.mode === 'per-currency' ? mixedNoRatesText : null,
          ]
            .filter(Boolean)
            .join(' · '),
          chartPngDataUrl: png,
          chartTitle: baseTitle,
          tableRows: [
            ['Project', 'Budget', 'Spent', 'Remaining', 'Burn %'],
            ...reportData.projects.map(row => [
              row.project_name,
              String(row.budget),
              String(row.spent),
              String(row.remaining),
              String(row.burn_pct),
            ]),
          ],
          tableCellColors: [
            [null, null, null, null, null],
            ...reportData.projects.map(row =>
              row.has_budget
                ? [
                    null,
                    null,
                    budgetSpentColor(row.burn_pct),
                    budgetRemainingColor(row.remaining),
                    budgetBurnPctColor(row.burn_pct),
                  ]
                : [null, null, null, null, null]
            ),
          ],
          kpis: [
            {
              label: t('btStatTotalBudget', { defaultValue: 'Total budget' }),
              value: moneyLines(totals, 'total_budget').join(' + '),
              sub: t('btStatTotalBudgetSub', {
                defaultValue: 'across projects with a budget',
              }),
              tone: '#1890ff',
            },
            {
              label: t('btStatSpent', { defaultValue: 'Spent' }),
              value: moneyLines(totals, 'spent').join(' + '),
              sub:
                totals.mode === 'per-currency'
                  ? totals.byCurrency
                      .map(c => `${c.currency} ${c.utilization_pct}%`)
                      .join(' · ')
                  : t('btStatSpentSub', {
                      defaultValue: '{{pct}}% of budget used',
                      pct: totals.kpis.utilization_pct,
                    }),
              tone: '#faad14',
            },
            {
              label: t('btStatRemaining', { defaultValue: 'Remaining' }),
              value: moneyLines(totals, 'remaining').join(' + '),
              sub:
                totals.mode === 'per-currency' && isRemainingNegative(totals)
                  ? t('btStatRemainingOverCurrenciesSub', {
                      defaultValue: 'over budget in {{currencies}}',
                      currencies: overBudgetCurrencies(totals).join(', '),
                    })
                  : t('statProjects', { defaultValue: 'projects' }),
              tone: isRemainingNegative(totals) ? '#ff4d4f' : '#52c41a',
            },
            {
              label: t('btStatOverBudget', { defaultValue: 'Over budget' }),
              value: String(reportData.kpis.over_budget_count),
              sub:
                reportData.kpis.over_budget_count > 0
                  ? t('btStatOverBudgetSub', { defaultValue: 'projects over budget' })
                  : t('statProjects', { defaultValue: 'projects' }),
              tone: reportData.kpis.over_budget_count > 0 ? '#ff4d4f' : '#52c41a',
            },
          ],
        });
      }
    } catch {
      message.error(t('exportFailed', { defaultValue: 'Export failed' }));
    } finally {
      setExporting(false);
    }
  };

  const hasExplicitProjectFilter = selectedProjectIds.length > 0;
  const chartProjects = useMemo(() => {
    if (!reportData?.projects?.length) return [];
    return projectsForAnalyticsChart(reportData.projects, {
      explicitProjectFilter: hasExplicitProjectFilter,
      limit: DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT,
    });
  }, [reportData, hasExplicitProjectFilter]);

  const chartProjectIds = useMemo(
    () => chartProjects.map(project => project.project_id),
    [chartProjects]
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
  if (orgConfig.error) {
    body = (
      <ReportErrorState
        message={orgConfig.error}
        onRetry={() => void dispatch(fetchOrgConfig())}
      />
    );
  } else if (!hasSelection) {
    body = (
      <ReportEmptyState
        title={t('btNoSelectionTitle', { defaultValue: 'Select projects or teams' })}
        description={t('btNoSelectionDescription', {
          defaultValue:
            'Choose one or more projects (or a team) to view budget spent vs remaining.',
        })}
      />
    );
  } else if (error) {
    body = <ReportErrorState message={error} onRetry={() => void loadSeries()} />;
  } else if (
    loading ||
    currencyRatesLoading ||
    (data && !matchingData) ||
    (matchingData && !reportData)
  ) {
    body = <ReportLoadingSkeleton />;
  } else if (matchingData && reportData && totals) {
    body = (
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        {fallbackWarning && (
          <Flex align="center" gap={8} wrap="wrap">
            <Text type="warning" style={{ fontSize: 12 }}>
              {fallbackWarning} {mixedNoRatesText}
            </Text>
            <Button size="small" type="link" onClick={() => setCurrencyRatesRetry(retry => retry + 1)}>
              {t('retry', { defaultValue: 'Retry' })}
            </Button>
          </Flex>
        )}
        <BudgetTrackingKpiTiles totals={totals} />
        <ChartTableWrapper
          chartTitle={title}
          chart={
            <>
              {!hasExplicitProjectFilter &&
                reportData.projects.length > DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT && (
                  <Text
                    type="secondary"
                    style={{ display: 'block', marginBottom: 8, fontSize: 12 }}
                  >
                    {t('phBarChartLatestNote', {
                      defaultValue:
                        'Showing the latest updated {{count}} projects in this graph. Select all projects to show every project.',
                      count: DEFAULT_ANALYTICS_CHART_PROJECT_LIMIT,
                    })}
                  </Text>
                )}
              <BudgetTrackingChart ref={chartRef} projects={chartProjects} />
            </>
          }
          table={<BudgetTrackingTable projects={reportData.projects} loading={loading} />}
        />
        {reportData.projects.length === 0 && (
          <Text type="secondary" style={{ color: token.colorTextSecondary }}>
            {t('btChartEmpty', { defaultValue: 'No budget data matches these filters.' })}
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
      exportDisabled={
        !isOrgConfigReady || !matchingData || !reportData || reportData.projects.length === 0
      }
      schedule={{
        reportKind: 'budget-tracking',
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

export default BudgetTrackingPage;
