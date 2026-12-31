// Dropping or resizing a Roadmap bar must leave it where it was dropped: no jump back to the
// old position and then forward again while the save and the refetches that follow it land.
import React, { useMemo } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider, useSelector } from 'react-redux';
import roadmapLayoutPreviewReducer from '@/features/roadmap/roadmap-layout-preview-slice';
import { GanttProvider } from '../../context/GanttContext';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import { parseRoadmapDate } from '../../utils/date-utils';
import { resetPendingTaskDates } from '../../utils/pending-task-dates';
import type { GanttTask } from '../../types/gantt-types';

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/hooks/useTaskCreationPermission', () => ({ default: () => ({ canCreateTask: true }) }));
vi.mock('@/api/api-client', () => ({
  getCsrfToken: () => 'token',
  refreshCsrfToken: async () => 'token',
}));
vi.mock('@/config/env', async importOriginal => {
  const actual = await importOriginal<{ default: object }>();
  return { ...actual, default: { ...actual.default, apiUrl: 'http://localhost:3000' } };
});
vi.mock('@/shared/antd-imports', async importOriginal => {
  const actual = await importOriginal<{ message: object }>();
  return { ...actual, message: { ...actual.message, success: mocks.success, error: mocks.error } };
});
vi.mock('../../services/roadmap-api.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  useUpdateTaskDatesMutation: () => [
    (args: unknown) => ({ unwrap: () => mocks.save(args) }),
    { isLoading: false },
  ],
}));
vi.mock('../gantt-markers/ProjectDateMarkers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProjectDateMarkers: () => ({ markers: [] }),
}));
vi.mock('react-i18next', () => {
  const interpolate = (template: string, vars: Record<string, unknown> = {}) =>
    template.replace(/\{\{(\w+)\}\}/g, (_m, key) => String(vars[key] ?? ''));
  return {
    useTranslation: () => ({
      t: (key: string, second?: unknown, third?: Record<string, unknown>) => {
        if (typeof second === 'string') return interpolate(second, third);
        const opts = (second ?? {}) as { defaultValue?: string } & Record<string, unknown>;
        return interpolate(opts.defaultValue ?? key, opts);
      },
      i18n: { language: 'en' },
    }),
  };
});

import { roadmapApi } from '../../services/roadmap-api.service';
import type { RoadmapTasksResponse } from '../../services/roadmap-api.service';
import { useTaskDateSaver } from '../../hooks/useTaskDateSaver';

const ARGS = { projectId: 'p1', groupBy: 'phase' as const };
const range = { start: new Date(2025, 11, 1), end: new Date(2026, 6, 1) };
const PX_PER_DAY = new UnifiedTimelineCalculator('day', range, 40).getPxPerDay();

const apiTask = (id: string, start: string, end: string, subtasks: RoadmapTasksResponse['subtasks'] = []) =>
  ({
    id,
    name: id,
    start_date: start,
    end_date: end,
    done: false,
    progress: 0,
    roadmap_sort_order: 0,
    parent_task_id: null,
    status_name: 'Todo',
    status_color: '#999999',
    priority_name: 'Low',
    priority_value: 0,
    priority_color: '#999999',
    phases: [],
    assignees: [],
    dependencies: [],
    subtasks,
  }) as RoadmapTasksResponse;

const apiSubtask = (id: string, start: string, end: string) => ({
  id,
  name: id,
  start_date: start,
  end_date: end,
  done: false,
  progress: 0,
  roadmap_sort_order: 0,
  parent_task_id: 'parent',
});

const response = (body: RoadmapTasksResponse[]) => ({ done: true, body, message: '' });

// Mirrors production: Date objects are rebuilt from the cached strings on every render.
const toGantt = (body: RoadmapTasksResponse[]): GanttTask[] => {
  const asTask = (t: { id: string; name: string; start_date: string | null; end_date: string | null }) => ({
    id: t.id,
    name: t.name,
    start_date: t.start_date ? parseRoadmapDate(t.start_date) : null,
    end_date: t.end_date ? parseRoadmapDate(t.end_date) : null,
    progress: 0,
    type: 'task' as const,
    phase_id: 'p0',
    phase_color: '#3b7ad4',
  });
  return [
    {
      id: 'phase-0',
      name: 'Phase 0',
      start_date: new Date(2026, 0, 1),
      end_date: new Date(2026, 5, 1),
      progress: 0,
      type: 'milestone',
      is_milestone: true,
      phase_id: 'p0',
      color: '#3b7ad4',
      expanded: true,
      children: body.map(t => ({
        ...asTask(t),
        children: t.subtasks.map(s => asTask(s)),
      })),
    },
  ];
};

const Harness: React.FC<{ onAllSaved: () => void; GanttChart: React.ComponentType<any> }> = ({
  onAllSaved,
  GanttChart,
}) => {
  const result = useSelector(roadmapApi.endpoints.getRoadmapTasks.select(ARGS));
  const save = useTaskDateSaver('p1', onAllSaved);
  const tasks = useMemo(() => toGantt(result.data?.body ?? []), [result.data]);
  const calc = useMemo(() => new UnifiedTimelineCalculator('day', range, 40), []);
  const containerRef = React.useRef<HTMLDivElement>(null);
  return (
    <GanttProvider
      value={{
        tasks,
        phases: [],
        viewMode: 'day',
        groupingMode: 'phase',
        projectId: 'p1',
        dateRange: range,
        onRefresh: () => {},
        timelineCalculator: calc,
        shouldScroll: true,
      }}
    >
      <>
        <GanttChart
          tasks={tasks}
          viewMode="day"
          containerRef={containerRef}
          dateRange={range}
          expandedTasks={new Set(['phase-0', 'parent', 'solo'])}
          projectId="p1"
          onSaveTaskDates={save}
        />
      </>
    </GanttProvider>
  );
};

const deferred = () => {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const sleep = (ms: number) => act(async () => void (await new Promise(r => setTimeout(r, ms))));

const barOf = (container: HTMLElement, name: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('.gantt-task-bar')).find(bar =>
    (bar.getAttribute('title') ?? '').startsWith(`${name} -`)
  ) as HTMLElement;

const label = (start: Date, end: Date) => `${start.toLocaleDateString()} to ${end.toLocaleDateString()}`;
const shown = (container: HTMLElement, name: string) =>
  (barOf(container, name).getAttribute('title') ?? '').split(' - ')[1].split('\n')[0];

const fire = (target: EventTarget, type: string, clientX: number) =>
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, button: 0 }));
  });

type Grip = 'move' | 'left' | 'right';
const dragBy = async (container: HTMLElement, name: string, grip: Grip, days: number) => {
  const bar = barOf(container, name);
  const target =
    grip === 'move'
      ? (bar.querySelector('.flex-1') as HTMLElement)
      : (bar.querySelector(`.gantt-bar-resize-cap.${grip}`) as HTMLElement);
  const dx = days * PX_PER_DAY;
  fire(target, 'pointerdown', 300);
  fire(document, 'pointermove', 300 + dx);
  fire(document, 'pointerup', 300 + dx);
  await sleep(80); // past the 50 ms click-guard timeout
};

const mount = async (body: RoadmapTasksResponse[]) => {
  const store = configureStore({
    reducer: {
      [roadmapApi.reducerPath]: roadmapApi.reducer,
      roadmapLayoutPreviewReducer,
      themeReducer: (s = { mode: 'light' }) => s,
      projectReducer: (s = { project: { color_code: '#222222' } }) => s,
    },
    middleware: gdm => gdm({ serializableCheck: false, immutableCheck: false }).concat(roadmapApi.middleware),
  });
  await act(async () => {
    await store.dispatch(roadmapApi.util.upsertQueryData('getRoadmapTasks', ARGS, response(body)));
  });
  const onAllSaved = vi.fn();
  const { default: GanttChart } = await import('./GanttChart');
  const view = render(
    <Provider store={store}>
      <Harness onAllSaved={onAllSaved} GanttChart={GanttChart} />
    </Provider>
  );
  await vi.waitFor(() => expect(view.container.querySelector('.gantt-task-bar')).toBeTruthy(), { timeout: 15000 });

  // Records every distinct label the bar shows, so a jump back and forth is visible.
  const history: string[] = [];
  const record = (name: string) => {
    const now = shown(view.container, name);
    if (history[history.length - 1] !== now) history.push(now);
  };
  return { store, container: view.container, onAllSaved, history, record };
};

const OLD = label(new Date(2026, 0, 5), new Date(2026, 0, 12));
const MOVED = label(new Date(2026, 0, 8), new Date(2026, 0, 15)); // +3 days

describe('Roadmap bar drop: stays where it was dropped', () => {
  beforeEach(() => {
    resetPendingTaskDates();
    mocks.save.mockReset();
    mocks.success.mockReset();
    mocks.error.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a drag stays put for the whole slow save, including past 500 ms', async () => {
    const save = deferred();
    mocks.save.mockReturnValue(save.promise);
    const { container, history, record, onAllSaved } = await mount([apiTask('solo', '2026-01-05', '2026-01-12')]);
    record('solo');
    expect(history).toEqual([OLD]);

    await dragBy(container, 'solo', 'move', 3);
    record('solo');
    await sleep(600);
    record('solo');
    expect(shown(container, 'solo')).toBe(MOVED);
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith({ task_id: 'solo', start_date: '2026-01-08', end_date: '2026-01-15' });
    expect(mocks.success).not.toHaveBeenCalled();

    await act(async () => save.resolve());
    await sleep(100);
    record('solo');
    expect(history).toEqual([OLD, MOVED]); // moved once, never back
    expect(mocks.success).toHaveBeenCalledTimes(1);
    expect(onAllSaved).toHaveBeenCalledTimes(1); // one follow-up refetch at most
  });

  it('a refetch returning the old dates while the save is in flight does not move the bar', async () => {
    const save = deferred();
    mocks.save.mockReturnValue(save.promise);
    const { container, store, history, record } = await mount([apiTask('solo', '2026-01-05', '2026-01-12')]);
    record('solo');
    await dragBy(container, 'solo', 'move', 3);
    record('solo');

    // The server has not committed yet, so the refetch still answers with the old dates.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(response([apiTask('solo', '2026-01-05', '2026-01-12')]))))
    );
    await act(async () => {
      await store.dispatch(roadmapApi.endpoints.getRoadmapTasks.initiate(ARGS, { forceRefetch: true }));
    });
    await sleep(600);
    record('solo');
    expect(shown(container, 'solo')).toBe(MOVED);

    // Even after the save lands, a response that was already in flight with old dates is ignored.
    const late = deferred();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        await late.promise;
        return new Response(JSON.stringify(response([apiTask('solo', '2026-01-05', '2026-01-12')])));
      })
    );
    await act(async () => {
      const request = store.dispatch(
        roadmapApi.endpoints.getRoadmapTasks.initiate(ARGS, { forceRefetch: true })
      );
      await sleep(20); // the request is on the wire
      save.resolve();
      await sleep(20);
      late.resolve();
      await request;
    });
    record('solo');
    expect(history).toEqual([OLD, MOVED]);

    // A request made after the save is trusted.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(response([apiTask('solo', '2026-01-08', '2026-01-15')]))))
    );
    await act(async () => {
      await store.dispatch(roadmapApi.endpoints.getRoadmapTasks.initiate(ARGS, { forceRefetch: true }));
    });
    record('solo');
    expect(history).toEqual([OLD, MOVED]);
  });

  it('a refresh that changes another task mid-drag does not drop the gesture', async () => {
    mocks.save.mockResolvedValue(undefined);
    const { container, store } = await mount([
      apiTask('solo', '2026-01-05', '2026-01-12'),
      apiTask('other', '2026-02-02', '2026-02-09'),
    ]);
    const target = barOf(container, 'solo').querySelector('.flex-1') as HTMLElement;
    const dx = 3 * PX_PER_DAY;
    // jsdom boxes are empty, which reads as "pointer at the edge" and auto-scrolls while we wait.
    const scroller = target.closest<HTMLElement>('.gantt-chart-scroll');
    if (scroller) {
      scroller.getBoundingClientRect = () => ({ left: -10_000, right: 10_000 }) as DOMRect;
    }

    fire(target, 'pointerdown', 300);
    fire(document, 'pointermove', 300 + dx);
    const before = barOf(container, 'other').getAttribute('title');
    await act(async () => {
      store.dispatch(
        roadmapApi.util.updateQueryData('getRoadmapTasks', ARGS, draft => {
          const other = draft.body.find(task => task.id === 'other')!;
          other.start_date = '2026-02-03';
          other.end_date = '2026-02-10';
        })
      );
    });
    await sleep(30);
    expect(barOf(container, 'other').getAttribute('title')).not.toBe(before); // the refresh rendered
    fire(document, 'pointerup', 300 + dx);
    await sleep(80);

    expect(mocks.save).toHaveBeenCalledWith({ task_id: 'solo', start_date: '2026-01-08', end_date: '2026-01-15' });
    expect(shown(container, 'solo')).toBe(MOVED);
  });

  it('a failed save puts the bar back once and shows an error', async () => {
    const save = deferred();
    mocks.save.mockReturnValue(save.promise);
    const { container, history, record, onAllSaved } = await mount([apiTask('solo', '2026-01-05', '2026-01-12')]);
    record('solo');
    await dragBy(container, 'solo', 'move', 3);
    record('solo');
    await sleep(600);
    expect(shown(container, 'solo')).toBe(MOVED);

    await act(async () => save.reject(new Error('boom')));
    await sleep(100);
    record('solo');
    expect(history).toEqual([OLD, MOVED, OLD]);
    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(onAllSaved).not.toHaveBeenCalled();
  });

  it.each([
    ['left', 2, label(new Date(2026, 0, 7), new Date(2026, 0, 12)), { start_date: '2026-01-07', end_date: '2026-01-12' }],
    ['right', 3, label(new Date(2026, 0, 5), new Date(2026, 0, 15)), { start_date: '2026-01-05', end_date: '2026-01-15' }],
  ] as const)('resizing from the %s end stays put through a slow save and rolls back on failure', async (grip, days, expected, body) => {
    const save = deferred();
    mocks.save.mockReturnValue(save.promise);
    const { container, history, record } = await mount([apiTask('solo', '2026-01-05', '2026-01-12')]);
    record('solo');
    await dragBy(container, 'solo', grip, days);
    record('solo');
    await sleep(600);
    expect(shown(container, 'solo')).toBe(expected);
    expect(mocks.save).toHaveBeenCalledWith({ task_id: 'solo', ...body });

    await act(async () => save.reject(new Error('boom')));
    await sleep(100);
    record('solo');
    expect(history).toEqual([OLD, expected, OLD]);
    expect(mocks.error).toHaveBeenCalledTimes(1);
  });

  it('a subtask drag stays put through a slow save', async () => {
    const save = deferred();
    mocks.save.mockReturnValue(save.promise);
    const { container, history, record } = await mount([
      { ...apiTask('parent', '2026-01-01', '2026-02-01', [apiSubtask('child', '2026-01-05', '2026-01-12')]) },
    ]);
    record('child');
    await dragBy(container, 'child', 'move', 3);
    record('child');
    await sleep(600);
    expect(shown(container, 'child')).toBe(MOVED);
    expect(mocks.save).toHaveBeenCalledWith({ task_id: 'child', start_date: '2026-01-08', end_date: '2026-01-15' });

    await act(async () => save.resolve());
    await sleep(100);
    record('child');
    expect(history).toEqual([OLD, MOVED]);
  });

  it('two quick drags of the same bar: the last position wins, saves go out in order', async () => {
    const first = deferred();
    const second = deferred();
    mocks.save.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { container, history, record, onAllSaved } = await mount([apiTask('solo', '2026-01-05', '2026-01-12')]);
    record('solo');

    await dragBy(container, 'solo', 'move', 3); // 8 – 15 Jan
    record('solo');
    await dragBy(container, 'solo', 'move', 2); // 10 – 17 Jan, while the first save is still pending
    record('solo');
    const FINAL = label(new Date(2026, 0, 10), new Date(2026, 0, 17));
    expect(shown(container, 'solo')).toBe(FINAL);
    expect(mocks.save).toHaveBeenCalledTimes(1); // second save waits for the first

    await act(async () => first.resolve());
    await sleep(50);
    record('solo');
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(mocks.save).toHaveBeenLastCalledWith({ task_id: 'solo', start_date: '2026-01-10', end_date: '2026-01-17' });
    expect(shown(container, 'solo')).toBe(FINAL);

    await act(async () => second.resolve());
    await sleep(100);
    record('solo');
    expect(history).toEqual([OLD, MOVED, FINAL]);
    expect(onAllSaved).toHaveBeenCalledTimes(1);
  });

  it('rolls back when the server returns HTTP 200 with done: false', async () => {
    mocks.save.mockResolvedValueOnce({ done: false, message: 'db error' });
    const { container, onAllSaved } = await mount([apiTask('solo', '2026-01-05', '2026-01-12')]);
    await dragBy(container, 'solo', 'move', 3);
    await sleep(100);
    expect(shown(container, 'solo')).toBe(OLD);
    expect(mocks.error).toHaveBeenCalled();
    expect(onAllSaved).not.toHaveBeenCalled();
  });
});
