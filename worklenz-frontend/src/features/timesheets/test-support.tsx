import type { ContextType, ReactElement } from 'react';
import { configureStore } from '@reduxjs/toolkit';
import { render } from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { Provider } from 'react-redux';
import { timesheetsApi } from '@/api/timesheets/timesheets.api';
import { SocketContext } from '@/socket/socketContext';
import type {
  IApprovalDetail,
  IApprovalQueue,
  IApprovalRow,
  ICellInput,
  ICellResult,
  IMyTimesheetWeek,
  ITimesheetCapabilities,
} from '@/types/timesheets/timesheets.types';
import en from '../../../public/locales/en/timesheets.json';

/** Test helpers for the timesheet screens: a real store, real en strings and a stubbed network. */

export const CAPABILITIES: ITimesheetCapabilities = {
  hasTimesheet: true,
  isApprover: false,
  canManageApprovers: false,
  isOrgAdmin: false,
  approvalsLocked: false,
};

export const WEEK_DAYS = [
  '2026-12-12',
  '2026-12-13',
  '2026-12-14',
  '2026-12-15',
  '2026-12-16',
  '2026-12-17',
  '2026-12-18',
];

/** A Saturday-to-Friday week with 40 required hours and 30 reported. Window allows one week each way. */
export const makeWeek = (overrides: Partial<IMyTimesheetWeek> = {}): IMyTimesheetWeek => ({
  weekStart: '2026-12-12',
  weekEnd: '2026-12-18',
  timezone: 'UTC',
  timezoneIsDefault: false,
  status: 'open',
  version: 1,
  preApprovals: false,
  editable: true,
  requiredSeconds: 40 * 3600,
  loggedSeconds: 30 * 3600,
  leaveSeconds: 0,
  reportedSeconds: 30 * 3600,
  availableSeconds: 10 * 3600,
  strictSubmit: false,
  countTimeOff: true,
  dailySeconds: 8 * 3600,
  requiredBreakdown: { baseSeconds: 40 * 3600, holidaySeconds: 0, leaveSeconds: 0 },
  days: WEEK_DAYS.map((date, index) => ({
    date,
    isWorkingDay: index > 1,
    isHoliday: false,
    holidayName: null,
    loggedSeconds: 0,
    leaveSeconds: 0,
  })),
  holidays: [],
  grid: [],
  showTeamLabel: false,
  leave: { approved: [], pending: [] },
  canSubmit: { allowed: true, code: null, message: null },
  submittedAt: null,
  submitNote: null,
  rejection: null,
  decision: null,
  approvers: [{ id: 'u-lead', name: 'Lee Lead', avatarUrl: null }],
  submitDueAt: '2026-12-18T23:59:00+00:00',
  overdue: false,
  rejectedWeeks: [],
  events: [],
  generatedAt: '2026-12-15T10:00:00.000Z',
  window: {
    earliest: '2026-12-05',
    latest: '2026-12-19',
    currentWeekStart: '2026-12-12',
    previous: '2026-12-05',
    next: '2026-12-19',
  },
  ...overrides,
});

export const makeRow = (overrides: Partial<IApprovalRow> = {}): IApprovalRow => ({
  member: { id: 'u-mia', name: 'Mia Member', avatarUrl: null },
  timesheetId: 'ts-mia',
  status: 'submitted',
  version: 2,
  requiredSeconds: 40 * 3600,
  reportedSeconds: 40 * 3600,
  availableSeconds: 0,
  short: false,
  submittedAt: '2026-12-15T09:00:00Z',
  decision: null,
  resubmitted: false,
  submitDueAt: '2026-12-18T23:59:00+00:00',
  overdue: false,
  // The server offers a reminder for open and rejected weeks only.
  remindable: overrides.status === 'open' || overrides.status === 'rejected',
  lastRemindedAt: null,
  remindedToday: false,
  ...overrides,
});

export const makeQueue = (
  rows: IApprovalRow[],
  overrides: Partial<IApprovalQueue> = {}
): IApprovalQueue => ({
  weekStart: '2026-12-12',
  teams: [{ id: 't-a', name: 'Team A' }],
  counts: rows.reduce((counts, row) => ({ ...counts, [row.status]: counts[row.status] + 1 }), {
    open: 0,
    submitted: 0,
    approved: 0,
    rejected: 0,
  }),
  rows,
  window: { earliest: '2026-11-21', latest: '2026-12-12', backEarliest: '2026-11-21' },
  ...overrides,
});

export const makeDetail = (overrides: Partial<IApprovalDetail> = {}): IApprovalDetail => {
  const week = makeWeek();
  return {
    timesheetId: 'ts-mia',
    member: { id: 'u-mia', name: 'Mia Member', avatarUrl: null },
    weekStart: week.weekStart,
    weekEnd: week.weekEnd,
    status: 'submitted',
    version: 2,
    requiredSeconds: 40 * 3600,
    loggedSeconds: 40 * 3600,
    leaveSeconds: 0,
    reportedSeconds: 40 * 3600,
    availableSeconds: 0,
    short: false,
    countTimeOff: week.countTimeOff,
    dailySeconds: week.dailySeconds,
    requiredBreakdown: week.requiredBreakdown,
    submittedAt: '2026-12-15T09:00:00Z',
    submitNote: null,
    previousRejection: null,
    decision: null,
    approvers: week.approvers,
    events: [],
    days: week.days,
    holidays: [],
    leave: { approved: [], pending: [] },
    grid: [],
    showTeamLabel: false,
    ...overrides,
  };
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

type Reply = (request: Request) => Response | Promise<Response>;

/** Replaces fetch. Returns the mock so a test can read the requested URLs. */
export function stubTimesheetApi(replies: {
  capabilities?: Reply;
  week?: Reply;
  cells?: Reply;
  entries?: Reply;
  submit?: Reply;
  recall?: Reply;
  /** Everything under /timesheets/approvals. */
  approvals?: Reply;
  /** Everything under /timesheets/approvers. */
  approvers?: Reply;
  /** Everything under /timesheets/settings. */
  settings?: Reply;
  /** The compliance report. */
  compliance?: Reply;
}) {
  const fetchMock = vi.fn(async (request: Request) => {
    const url = request.url;
    if (url.includes('/timesheets/compliance') && replies.compliance)
      return replies.compliance(request);
    if (url.includes('/timesheets/approvals') && replies.approvals)
      return replies.approvals(request);
    if (url.includes('/timesheets/approvers') && replies.approvers)
      return replies.approvers(request);
    if (url.includes('/timesheets/settings') && replies.settings) return replies.settings(request);
    if (url.includes('/cells') && request.method === 'PUT' && replies.cells)
      return replies.cells(request);
    if (url.endsWith('/submit') && request.method === 'POST' && replies.submit)
      return replies.submit(request);
    if (url.endsWith('/recall') && request.method === 'POST' && replies.recall)
      return replies.recall(request);
    if (url.includes('/timesheets/my/entries') && replies.entries) return replies.entries(request);
    if (url.includes('/timesheets/me/capabilities') && replies.capabilities)
      return replies.capabilities(request);
    if (url.includes('/timesheets/my') && replies.week) return replies.week(request);
    return json(404, { done: false, body: null });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export const okCapabilities =
  (overrides: Partial<ITimesheetCapabilities> = {}): Reply =>
  () =>
    json(200, { done: true, body: { ...CAPABILITIES, ...overrides } });
export const okWeek =
  (overrides: Partial<IMyTimesheetWeek> = {}): Reply =>
  () =>
    json(200, { done: true, body: makeWeek(overrides) });
/** A cells reply that answers each cell with `decide(cell)`; by default every cell is saved. */
export const cellsReply =
  (decide: (cell: ICellInput) => Partial<ICellResult> = () => ({})): Reply =>
  async request => {
    const { cells } = (await request.clone().json()) as { cells: ICellInput[] };
    const results: ICellResult[] = cells.map(cell => ({
      taskId: cell.taskId,
      date: cell.date,
      ok: true,
      status: 200,
      seconds: cell.seconds,
      ...decide(cell),
    }));
    return json(200, {
      done: true,
      body: { weekStart: '2026-12-12', results, allSaved: results.every(r => r.ok) },
    });
  };
export const okEntry: Reply = () => json(200, { done: true, body: { ids: ['l1'] } });
export const refusedEntry =
  (status: number, code: string, message: string): Reply =>
  () =>
    json(status, { done: false, body: { code }, message });
export const failing: Reply = () => json(500, { done: false, body: null, message: 'boom' });

/** Stands in for the app's socket: `emit` plays an event from the server. */
export function fakeSocket() {
  const listeners = new Map<string, Set<() => void>>();
  return {
    on: (event: string, listener: () => void) => {
      listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
    },
    off: (event: string, listener: () => void) => {
      listeners.get(event)?.delete(listener);
    },
    emit: (event: string) => listeners.get(event)?.forEach(listener => listener()),
  };
}

const LocationProbe = () => {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search}</div>;
};

export async function renderTimesheets(
  ui: ReactElement,
  options: { route?: string; path?: string; socket?: ReturnType<typeof fakeSocket> } = {}
) {
  const socket = {
    socket: options.socket ?? fakeSocket(),
    connected: true,
    modalContextHolder: <></>,
  } as unknown as ContextType<typeof SocketContext>;
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { timesheets: en } },
    interpolation: { escapeValue: false },
  });
  const store = configureStore({
    reducer: {
      [timesheetsApi.reducerPath]: timesheetsApi.reducer,
      // The upgrade preview reads the theme.
      themeReducer: () => ({ mode: 'light' }),
    },
    middleware: getDefault => getDefault().concat(timesheetsApi.middleware),
  });
  return render(
    <Provider store={store}>
      <I18nextProvider i18n={i18n}>
        <SocketContext.Provider value={socket}>
          <MemoryRouter initialEntries={[options.route ?? '/worklenz/home/my-timesheet']}>
            <Routes>
              <Route path={options.path ?? '/worklenz/home/my-timesheet'} element={ui} />
              <Route path="*" element={<div>elsewhere</div>} />
            </Routes>
            <LocationProbe />
          </MemoryRouter>
        </SocketContext.Provider>
      </I18nextProvider>
    </Provider>
  );
}
