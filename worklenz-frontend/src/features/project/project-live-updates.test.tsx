// FR-6: project date and colour events update the open project in the store, so every open
// Roadmap's markers and default bar colour follow without a reload.
import React from 'react';
import { execFileSync } from 'child_process';
import path from 'path';
import { pathToFileURL } from 'url';
import { renderHook, act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import projectReducer, { setProject } from '@/features/project/project.slice';
import { projectsApi } from '@/api/projects/projects.v1.api.service';
import { SocketEvents } from '@/shared/socket-events';
import { GanttProvider } from '@/pages/projects/projectView/gantt/context/gantt-context';
import { UnifiedTimelineCalculator } from '@/pages/projects/projectView/gantt/utils/unified-timeline-calculator';
import { useProjectDateMarkers } from '@/pages/projects/projectView/gantt/components/gantt-markers/ProjectDateMarkers';
import { parseProjectDate } from '@/pages/projects/projectView/gantt/components/gantt-markers/project-date-markers';
import {
  applyProjectDateEvent,
  createProjectLiveHandlers,
  normalizeProjectDate,
  refreshProjectSilently,
} from './project-live-updates';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; date?: string }) =>
      (options?.defaultValue ?? key).replace('{{date}}', options?.date ?? ''),
    i18n: { language: 'en' },
  }),
}));

const PROJECT = 'project-1';

const makeStore = (project: Record<string, unknown> | null = { id: PROJECT, color_code: '#111111' }) => {
  const store = configureStore({
    reducer: { projectReducer },
    middleware: getDefault => getDefault({ serializableCheck: false, immutableCheck: false }),
  });
  if (project) store.dispatch(setProject(project as never));
  return store;
};
const projectOf = (store: ReturnType<typeof makeStore>) => store.getState().projectReducer.project as Record<string, unknown>;

describe('normalizeProjectDate', () => {
  it('keeps a plain calendar day, and the day part of a timestamp', () => {
    expect(normalizeProjectDate('2026-03-10')).toBe('2026-03-10');
    expect(normalizeProjectDate('2026-03-10T00:00:00.000Z')).toBe('2026-03-10');
    expect(normalizeProjectDate(' 2026-03-10 ')).toBe('2026-03-10');
  });
  it('null, undefined and blank mean "cleared"', () => {
    expect(normalizeProjectDate(null)).toBeNull();
    expect(normalizeProjectDate(undefined)).toBeNull();
    expect(normalizeProjectDate('')).toBeNull();
    expect(normalizeProjectDate('   ')).toBeNull();
  });
  it('anything that is not a date is ignored (undefined), not treated as a clear', () => {
    expect(normalizeProjectDate('soon')).toBeUndefined();
    expect(normalizeProjectDate(20260310)).toBeUndefined();
    expect(normalizeProjectDate('10/03/2026')).toBeUndefined();
  });
});

describe('applyProjectDateEvent', () => {
  it('a start date event updates the open project, and only that field', () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-01-01', end_date: '2026-06-30' });
    applyProjectDateEvent(store.dispatch, PROJECT, 'start', { project_id: PROJECT, start_date: '2026-02-02' });
    expect(projectOf(store)).toMatchObject({ start_date: '2026-02-02', end_date: '2026-06-30' });
  });

  it('an end date event updates the end date only', () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-01-01', end_date: '2026-06-30' });
    applyProjectDateEvent(store.dispatch, PROJECT, 'end', { project_id: PROJECT, end_date: '2026-07-31' });
    expect(projectOf(store)).toMatchObject({ start_date: '2026-01-01', end_date: '2026-07-31' });
  });

  it('ignores an event for another project, or one without a project id', () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-01-01' });
    expect(applyProjectDateEvent(store.dispatch, PROJECT, 'start', { project_id: 'other', start_date: '2026-02-02' })).toBe(false);
    expect(applyProjectDateEvent(store.dispatch, PROJECT, 'start', { start_date: '2026-02-02' })).toBe(false);
    expect(applyProjectDateEvent(store.dispatch, PROJECT, 'start', undefined)).toBe(false);
    expect(projectOf(store).start_date).toBe('2026-01-01');
  });

  it('a cleared date (null, or the key missing) clears that date', () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-01-01', end_date: '2026-06-30' });
    applyProjectDateEvent(store.dispatch, PROJECT, 'start', { project_id: PROJECT, start_date: null });
    expect(projectOf(store).start_date).toBeNull();
    applyProjectDateEvent(store.dispatch, PROJECT, 'end', { project_id: PROJECT });
    expect(projectOf(store).end_date).toBeNull();
  });

  it('an unreadable value leaves the stored date alone', () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-01-01' });
    expect(applyProjectDateEvent(store.dispatch, PROJECT, 'start', { project_id: PROJECT, start_date: 'tomorrow' })).toBe(false);
    expect(projectOf(store).start_date).toBe('2026-01-01');
  });
});

// Vitest cannot change the time zone of its own process (assigning process.env.TZ has no effect
// inside a test), so each zone runs in a real Node process that sets TZ itself, then asks the real
// parseProjectDate / normalizeProjectDate (both dependency free) for the calendar day.
const canRunTypeScript = Boolean((process.features as { typescript?: unknown }).typescript);
const markersFile = pathToFileURL(
  path.resolve(__dirname, '../../pages/projects/projectView/gantt/components/gantt-markers/project-date-markers.ts')
).href;
const normalizeFile = pathToFileURL(path.resolve(__dirname, './project-date-normalize.ts')).href;

const inZone = (zone: string) => {
  const script = `
    import { parseProjectDate } from ${JSON.stringify(markersFile)};
    import { normalizeProjectDate } from ${JSON.stringify(normalizeFile)};
    process.env.TZ = process.argv[1];
    const day = d => d && [d.getFullYear(), d.getMonth() + 1, d.getDate()];
    const sent = ['2026-03-10', '2026-03-10T00:00:00.000Z', '2026-12-31', '2026-01-01'];
    console.log(JSON.stringify({
      offset: new Date(2026, 2, 10).getTimezoneOffset(),
      naive: new Date('2026-03-10').getDate(),
      days: sent.map(value => day(parseProjectDate(normalizeProjectDate(value)))),
    }));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script, zone], { encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').pop() as string) as { offset: number; naive: number; days: number[][] };
};

describe.skipIf(!canRunTypeScript)('the marker for a "YYYY-MM-DD" date does not shift a day in any time zone', () => {
  it('the zones really differ, and a naive new Date(string) WOULD shift (so this test is sensitive)', () => {
    const la = inZone('America/Los_Angeles');
    const nz = inZone('Pacific/Auckland');
    expect(la.offset).not.toBe(nz.offset);
    expect(la.naive).toBe(9); // UTC midnight of the 10th is still the 9th in Los Angeles
    expect(nz.naive).toBe(10);
  });

  it.each(['America/Los_Angeles', 'Pacific/Auckland', 'Asia/Colombo', 'Pacific/Kiritimati', 'UTC'])(
    'in %s the marker date is the day that was sent',
    zone => {
      expect(inZone(zone).days).toEqual([[2026, 3, 10], [2026, 3, 10], [2026, 12, 31], [2026, 1, 1]]);
    }
  );
});

describe('markers follow the store, and a cleared date removes its marker', () => {
  it('draws, moves and removes the project start / end markers as events arrive', () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-03-10', end_date: '2026-05-20' });
    const range = { start: new Date(2026, 0, 1), end: new Date(2026, 11, 31) };
    const calculator = new UnifiedTimelineCalculator('week', range, 20);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <Provider store={store as never}>
        <GanttProvider
          value={{
            tasks: [],
            phases: [],
            viewMode: 'week',
            groupingMode: 'phase',
            projectId: PROJECT,
            dateRange: range,
            onRefresh: () => {},
            timelineCalculator: calculator,
          }}
        >
          {children}
        </GanttProvider>
      </Provider>
    );
    const { result } = renderHook(() => useProjectDateMarkers(), { wrapper });
    const kinds = () => result.current.markers.map(marker => marker.kind).sort();
    expect(kinds()).toEqual(['end', 'start']);
    const before = result.current.markers.find(marker => marker.kind === 'start')!.x;

    act(() => {
      applyProjectDateEvent(store.dispatch, PROJECT, 'start', { project_id: PROJECT, start_date: '2026-04-14' });
    });
    expect(result.current.markers.find(marker => marker.kind === 'start')!.x).toBeGreaterThan(before);

    act(() => {
      applyProjectDateEvent(store.dispatch, PROJECT, 'end', { project_id: PROJECT, end_date: null });
    });
    expect(kinds()).toEqual(['start']);

    act(() => {
      applyProjectDateEvent(store.dispatch, PROJECT, 'start', { project_id: PROJECT });
    });
    expect(result.current.markers).toEqual([]);
    expect(result.current.stripHeight).toBe(0);
  });
});

describe('refreshProjectSilently (PROJECT_DATA_CHANGE: colour and other edits)', () => {
  beforeEach(() => vi.restoreAllMocks());

  const mockFetch = (body: Record<string, unknown> | null, fail = false) =>
    vi.spyOn(projectsApi.endpoints.getProject, 'initiate').mockReturnValue((() => ({
      unwrap: async () => {
        if (fail) throw new Error('network');
        return { body };
      },
      unsubscribe: vi.fn(),
    })) as never);

  it('merges the fresh project into the store, so the default bar colour changes', async () => {
    const store = makeStore({ id: PROJECT, name: 'P', color_code: '#111111', start_date: '2026-03-10' });
    mockFetch({ id: PROJECT, name: 'P', color_code: '#abcdef', start_date: '2026-03-10' });
    await store.dispatch(refreshProjectSilently(PROJECT) as never);
    expect(projectOf(store).color_code).toBe('#abcdef');
  });

  it('never raises projectLoading, which is what would swap the Roadmap for a skeleton and unmount it', async () => {
    const store = makeStore();
    const seen: boolean[] = [];
    store.subscribe(() => seen.push(store.getState().projectReducer.projectLoading));
    mockFetch({ id: PROJECT, color_code: '#abcdef' });
    await store.dispatch(refreshProjectSilently(PROJECT) as never);
    expect(projectOf(store).color_code).toBe('#abcdef');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(value => value === false)).toBe(true);
  });

  it('drops a late answer when the user has already moved to another project', async () => {
    const store = makeStore({ id: 'other-project', color_code: '#222222' });
    mockFetch({ id: PROJECT, color_code: '#abcdef' });
    const applied = await store.dispatch(refreshProjectSilently(PROJECT) as never);
    expect(applied).toBe(false);
    expect(projectOf(store).color_code).toBe('#222222');
  });

  it('a failed refetch leaves the store as it was', async () => {
    const store = makeStore({ id: PROJECT, color_code: '#111111' });
    mockFetch(null, true);
    expect(await store.dispatch(refreshProjectSilently(PROJECT) as never)).toBe(false);
    expect(projectOf(store).color_code).toBe('#111111');
  });
});

describe('createProjectLiveHandlers', () => {
  it('each event still shows its toast and now also updates the store', async () => {
    const store = makeStore({ id: PROJECT, start_date: '2026-01-01', end_date: '2026-06-30', color_code: '#111111' });
    const toast = vi.fn();
    const notify = vi.fn(() => toast);
    vi.spyOn(projectsApi.endpoints.getProject, 'initiate').mockReturnValue((() => ({
      unwrap: async () => ({ body: { id: PROJECT, color_code: '#abcdef', start_date: '2026-01-01', end_date: '2026-06-30' } }),
      unsubscribe: vi.fn(),
    })) as never);

    const handlers = createProjectLiveHandlers({ projectId: PROJECT, dispatch: store.dispatch as never, notify });
    expect(Object.keys(handlers).sort()).toEqual(
      [
        SocketEvents.PROJECT_START_DATE_CHANGE.toString(),
        SocketEvents.PROJECT_END_DATE_CHANGE.toString(),
        SocketEvents.PROJECT_DATA_CHANGE.toString(),
      ].sort()
    );

    handlers[SocketEvents.PROJECT_START_DATE_CHANGE.toString()]({ project_id: PROJECT, start_date: '2026-02-02' });
    handlers[SocketEvents.PROJECT_END_DATE_CHANGE.toString()]({ project_id: PROJECT, end_date: null });
    expect(projectOf(store)).toMatchObject({ start_date: '2026-02-02', end_date: null });

    handlers[SocketEvents.PROJECT_DATA_CHANGE.toString()]();
    await vi.waitFor(() => expect(projectOf(store).color_code).toBe('#abcdef'));

    expect(toast).toHaveBeenCalledTimes(3);
  });
});
