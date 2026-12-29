/**
 * S13: every report page says which time it counts. The ones the approved-time setting does not
 * filter say "All logged time", the filtered ones "Approved time only", and only while it is on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ComponentType, lazy, Suspense } from 'react';

const state = vi.hoisted(() => ({ on: false, requests: [] as Array<[string, unknown]> }));

vi.mock('react-i18next', async importOriginal => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en', changeLanguage: () => Promise.resolve() },
  }),
}));

/** Finance requests answer as the server does while on; everything else stays loading. */
vi.mock('@/api/api-client', () => {
  const bodyOf = (url: string): unknown => {
    if (url.includes('/finance-overview/')) return null;
    if (url.includes('/project-finance/project/'))
      return { groups: [], project_rate_cards: [], project: { id: 'p1' } };
    if (/\/project-insights\/p1\?/.test(url)) return {};
    return undefined;
  };
  const request = (url: string, config?: { params?: unknown }) => {
    state.requests.push([url, config?.params]);
    const body = bodyOf(url);
    if (body === undefined) return new Promise(() => {});
    const approvedOnly = { applied: true, can_show_all: true, pending_seconds: 7200 };
    return Promise.resolve({
      data: { done: true, body, ...(state.on ? { approved_only: approvedOnly } : {}) },
    });
  };
  const client = { get: request, post: request, put: request, patch: request, delete: request };
  return { default: client, apiClient: client };
});

vi.mock('@/socket/socketContext', () => ({
  useSocket: () => ({ socket: null, connected: false }),
}));

/** The segments draw canvas charts; the label under test is the tab's own header. */
vi.mock('@/pages/projects/projectView/insights/insights-overview/insights-overview', () => ({
  default: () => null,
}));

vi.mock('@/features/timesheets/useReportsApprovedOnly', () => ({
  useReportsApprovedOnly: () => state.on,
}));

import { store } from '@/app/store';
import { setShowAllTime } from '@/features/reporting/approved-only/approved-only.slice';

type Page = () => Promise<{ default: ComponentType }>;

const UNFILTERED: Array<[string, Page]> = [
  ['Overview', () => import('@/pages/reporting/overview-reports/overview-reports')],
  ['Projects', () => import('@/pages/reporting/projects-reports/projects-reports')],
  ['Members', () => import('@/pages/reporting/members-reports/members-reports')],
  ['All tasks', () => import('@/pages/reporting/all-tasks-reports/all-tasks-reports')],
  ['Time report', () => import('@/pages/reporting/analytics/TimeReportPage')],
  ['Utilization', () => import('@/pages/reporting/analytics/UtilizationPage')],
  ['Budget tracking', () => import('@/pages/reporting/analytics/BudgetTrackingPage')],
  ['Project health', () => import('@/pages/reporting/analytics/ProjectHealthPage')],
];

const FILTERED: Array<[string, Page]> = [
  ['Overview', () => import('@/pages/finance-overview/FinanceOverviewPage')],
  ['Project finance tab', () => import('@/pages/projects/projectView/finance/ProjectViewFinance')],
  ['Project insights tab', () => import('@/pages/projects/projectView/insights/project-view-insights')],
  ['Budgets', () => import('@/pages/finance-overview/FinanceBudgetsPage')],
  ['Billable time', () => import('@/pages/finance-overview/FinanceBillableTimePage')],
  ['Utilization', () => import('@/pages/finance-overview/FinanceUtilizationPage')],
  ['Profitability', () => import('@/pages/finance-overview/FinanceProfitabilityPage')],
  ['Forecasts', () => import('@/pages/finance-overview/FinanceForecastsPage')],
];

const show = (page: Page) => {
  const Component = lazy(page);
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/projects/p1']}>
        <Suspense fallback={<span>loading page</span>}>
          <Routes>
            <Route path="/projects/:projectId" element={<Component />} />
          </Routes>
        </Suspense>
      </MemoryRouter>
    </Provider>
  );
};

const loaded = () =>
  vi.waitFor(() => expect(screen.queryByText('loading page')).not.toBeInTheDocument(), {
    timeout: 20000,
  });

beforeEach(() => {
  state.on = false;
  state.requests = [];
  store.dispatch(setShowAllTime(false));
});
afterEach(cleanup);

describe.each(UNFILTERED)('%s report', (_name, page) => {
  it('says "All logged time" only while the setting is on', async () => {
    show(page);
    await loaded();
    expect(screen.queryByText('All logged time')).not.toBeInTheDocument();
    cleanup();

    state.on = true;
    show(page);
    await loaded();
    expect(screen.getByText('All logged time')).toBeInTheDocument();
  }, 40000);
});

describe.each(FILTERED)('finance %s', (_name, page) => {
  it('says "Approved time only" with the pending hours while the setting is on', async () => {
    state.on = true;
    show(page);
    await loaded();
    expect(await screen.findByText('Approved time only')).toBeInTheDocument();
    expect(screen.getByText(/pending approval/)).toBeInTheDocument();
  }, 40000);

  it('has no label while it is off', async () => {
    show(page);
    await loaded();
    // The store outlives a page: a slice keeps the last label until its figures arrive again.
    await vi.waitFor(() =>
      expect(screen.queryByText('Approved time only')).not.toBeInTheDocument()
    );
    expect(screen.queryByText('All logged time')).not.toBeInTheDocument();
  }, 40000);
});

/** The requests each filtered report makes for its figures. */
const FIGURES =
  /finance-overview\/(portfolio|budgets|billable-time|utilization|profitability|forecasts)|project-finance\/project\/p1\/tasks|project-insights\/p1\?/;

const sentShowAll = () =>
  state.requests
    .filter(([url]) => FIGURES.test(url))
    .map(([, params]) => (params as { show_all_time?: boolean } | undefined)?.show_all_time);

describe.each(FILTERED)('finance %s, "Show all logged time"', (_name, page) => {
  it('asks for all time only once an Owner or Admin switches it on', async () => {
    state.on = true;
    show(page);
    await loaded();
    await vi.waitFor(() => expect(sentShowAll().length).toBeGreaterThan(0));
    expect(sentShowAll()).not.toContain(true);

    state.requests = [];
    act(() => void store.dispatch(setShowAllTime(true)));
    await vi.waitFor(() => expect(sentShowAll()).toContain(true));
  }, 40000);
});
