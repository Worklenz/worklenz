// FR-6 / FR-11 on the Roadmap page itself: a phase event (or a project data / date merge) refreshes
// what is shown WITHOUT remounting the chart, so scroll position, open sections and an unsaved
// Layout colour preview all survive. A deleted phase's tasks land in "Unmapped" with no tint.
//
// The real ProjectViewGantt and the real GanttChart run; only the network hooks, the socket, and
// the panels that are not under test are replaced.
import React, { forwardRef, useEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import projectReducer, { mergeProject, setProject } from '@/features/project/project.slice';
import roadmapLayoutPreviewReducer, {
  getRoadmapTabKey,
  selectEffectiveTaskColor,
  setPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import roadmapLayoutReducer from '@/features/roadmap/roadmap-layout.slice';
import taskStatusReducer from '@/features/taskAttributes/taskStatusSlice';
import priorityReducer from '@/features/taskAttributes/taskPrioritySlice';
import taskDrawerReducer from '@/features/task-drawer/task-drawer.slice';
import { SocketEvents } from '@/shared/socket-events';
import type { ProjectPhaseResponse, RoadmapTasksResponse } from './services/roadmap-api.service';

// ---- the fake world the mocks read from ------------------------------------------------------
const world = vi.hoisted(() => ({
  tasks: [] as unknown[],
  phases: [] as unknown[],
  refetchTasks: vi.fn(),
  refetchPhases: vi.fn(),
  taskQueryOptions: [] as unknown[],
  phaseQueryOptions: [] as unknown[],
  handlers: new Map<string, Set<(...args: unknown[]) => void>>(),
  chartMounts: 0,
  // What the server would return after the change, and a way to re-render once it arrives.
  next: { tasks: [] as unknown[], phases: [] as unknown[] },
  touch: () => {},
}));

// One socket object for the whole run, as in the app: a new one per render would re-run the page's
// socket effect on every render and cancel its pending debounce.
vi.mock('@/socket/socketContext', () => {
  const socket = {
    on: (event: string, handler: (...args: unknown[]) => void) => {
      if (!world.handlers.has(event)) world.handlers.set(event, new Set());
      world.handlers.get(event)!.add(handler);
    },
    off: (event: string, handler: (...args: unknown[]) => void) => world.handlers.get(event)?.delete(handler),
    once: vi.fn(),
    emit: vi.fn(),
  };
  const value = { socket };
  return { useSocket: () => value };
});
// The page loads statuses and priorities on mount; keep those off the network.
vi.mock('@/features/taskAttributes/taskPrioritySlice', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchPriorities: () => ({ type: 'test/noop-priorities' }),
}));
vi.mock('@/features/taskAttributes/taskStatusSlice', async importOriginal => ({
  ...(await importOriginal<object>()),
  fetchStatuses: () => ({ type: 'test/noop-statuses' }),
  fetchStatusesCategories: () => ({ type: 'test/noop-status-categories' }),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/hooks/useTaskCreationPermission', () => ({ default: () => ({ canCreateTask: true }) }));
vi.mock('react-i18next', async importOriginal => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string, second?: unknown) =>
      typeof second === 'string' ? second : ((second as { defaultValue?: string })?.defaultValue ?? key),
    i18n: { language: 'en' },
  }),
}));
vi.mock('./services/roadmap-api.service', async importOriginal => ({
  ...(await importOriginal<object>()),
  useGetRoadmapTasksQuery: (_args: unknown, options: unknown) => {
    world.taskQueryOptions.push(options);
    return { data: { body: world.tasks }, error: undefined, isLoading: false, refetch: world.refetchTasks };
  },
  useGetProjectPhasesQuery: (_args: unknown, options: unknown) => {
    world.phaseQueryOptions.push(options);
    return { data: { body: world.phases }, error: undefined, isLoading: false, refetch: world.refetchPhases };
  },
  useReorderPhasesMutation: () => [vi.fn(), { isLoading: false }],
}));

// Panels that are not under test.
vi.mock('./components/gantt-toolbar/GanttToolbar', () => ({ default: () => null }));
vi.mock('./components/gantt-timeline/GanttTimeline', () => ({
  default: forwardRef<HTMLDivElement>((_props, ref) => <div ref={ref} />),
}));
vi.mock('./components/gantt-task-list/GanttTaskList', () => ({
  default: forwardRef<HTMLDivElement, { tasks: Array<{ id: string; phase_id?: string | null }>; expandedTasks: Set<string> }>(
    ({ tasks, expandedTasks }, ref) => (
      <div ref={ref} data-testid="task-list" data-expanded={Array.from(expandedTasks).sort().join(',')}>
        {tasks.map(task => (
          <span key={task.id} data-row={task.id} data-phase={String(task.phase_id ?? 'none')} />
        ))}
      </div>
    ),
  ),
}));
vi.mock('./components/phase-details-modal/PhaseDetailsModal', () => ({ default: () => null }));
vi.mock('@components/task-management/ManagePhaseModal', () => ({ default: () => null }));
vi.mock('@components/task-management/ManageStatusModal', () => ({ default: () => null }));

// The REAL chart, wrapped only to count how many times it is mounted.
vi.mock('./components/gantt-chart/GanttChart', async importOriginal => {
  const Real = (await importOriginal<{ default: React.ComponentType<any> }>()).default;
  const Counted = forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) => {
    useEffect(() => {
      world.chartMounts += 1;
    }, []);
    return <Real {...props} ref={ref} />;
  });
  return { default: Counted };
});

import ProjectViewGantt from './ProjectViewGantt';

// ---- data -------------------------------------------------------------------------------------
const PROJECT = 'p1';
const RED = '#d43b3b';
const BLUE = '#3b7ad4';

const phase = (id: string, color: string, sort: number): ProjectPhaseResponse => ({
  id,
  name: id,
  color_code: color,
  start_date: null,
  end_date: null,
  sort_index: sort,
  todo_progress: 0,
  doing_progress: 0,
  done_progress: 0,
  total_tasks: 1,
});
const task = (id: string, phaseId: string | null, color: string | null): RoadmapTasksResponse => ({
  id,
  name: id,
  start_date: '2026-01-05',
  end_date: '2026-01-12',
  done: false,
  progress: 0,
  roadmap_sort_order: 0,
  parent_task_id: null,
  status_name: 'To do',
  status_color: '#999999',
  priority_name: 'Medium',
  priority_value: 1,
  priority_color: '#faad14',
  phases: phaseId ? [{ phase_id: phaseId, phase_name: phaseId, phase_color: color ?? '' }] : [],
  assignees: [],
  dependencies: [],
  subtasks: [],
});

const mount = () => {
  const store = configureStore({
    reducer: {
      projectReducer,
      roadmapLayoutPreviewReducer,
      roadmapLayoutReducer,
      taskStatusReducer,
      priorityReducer,
      taskDrawerReducer,
      themeReducer: (s = { mode: 'light' }) => s,
    },
    middleware: getDefault => getDefault({ serializableCheck: false, immutableCheck: false }),
  });
  store.dispatch(setProject({ id: PROJECT, name: 'P', color_code: '#222222', start_date: '2026-01-01', end_date: '2026-06-30' } as never));
  const view = render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[`/p/${PROJECT}`]}>
        <Routes>
          <Route path="/p/:projectId" element={<ProjectViewGantt />} />
        </Routes>
      </MemoryRouter>
    </Provider>
  );
  // A refetch swaps in the "server" data and re-renders, as RTK Query does when it completes.
  world.touch = () => act(() => { store.dispatch(mergeProject({})); });
  const applyNext = () => {
    world.tasks = world.next.tasks;
    world.phases = world.next.phases;
    world.touch();
  };
  world.refetchTasks.mockImplementation(applyNext);
  return { store, ...view };
};

const emit = (event: SocketEvents, payload?: unknown) =>
  act(() => {
    world.handlers.get(event.toString())?.forEach(handler => handler(payload));
  });

const chartScroll = (container: HTMLElement) => container.querySelector<HTMLElement>('.gantt-chart-scroll') as HTMLElement;
const phaseBands = (container: HTMLElement) => container.querySelectorAll('[data-phase-span]').length;

// ---- tests ------------------------------------------------------------------------------------
describe('Roadmap page live updates', { timeout: 120000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    world.handlers.clear();
    world.chartMounts = 0;
    world.taskQueryOptions.length = 0;
    world.phaseQueryOptions.length = 0;
    world.refetchTasks.mockReset();
    world.refetchPhases.mockReset();
    world.tasks = [task('T1', 'P1', RED), task('T2', 'P2', BLUE)];
    world.phases = [phase('P1', RED, 1), phase('P2', BLUE, 2)];
    localStorage.setItem(`roadmap-expanded-${PROJECT}-phase`, JSON.stringify(['phase-P1', 'phase-P2']));
  });

  it('listens for the phase event, and keeps the 30 s poll as a fallback', async () => {
    mount();
    expect(world.handlers.get(SocketEvents.PROJECT_PHASES_UPDATED.toString())?.size).toBe(1);
    expect((world.taskQueryOptions.at(-1) as { pollingInterval?: number }).pollingInterval).toBe(30000);
    expect((world.phaseQueryOptions.at(-1) as { pollingInterval?: number }).pollingInterval).toBe(30000);
  });

  it('a phase event refetches tasks and phases once (several events in a burst collapse into one)', async () => {
    mount();
    emit(SocketEvents.PROJECT_PHASES_UPDATED, { project_id: PROJECT, action: 'recolored', phase_id: 'P1' });
    emit(SocketEvents.PROJECT_PHASES_UPDATED, { project_id: PROJECT, action: 'renamed', phase_id: 'P1' });
    emit(SocketEvents.PROJECT_PHASES_UPDATED, { project_id: PROJECT, action: 'reordered' });
    await vi.waitFor(() => expect(world.refetchTasks).toHaveBeenCalledTimes(1));
    expect(world.refetchPhases).toHaveBeenCalledTimes(1);
  });

  it('keeps scroll position, open sections and an unsaved colour preview through a refresh, without remounting the chart', async () => {
    const { store, container } = mount();
    store.dispatch(setPreviewTaskColor({ tabKey: getRoadmapTabKey(PROJECT), rule: 'status' }));

    // The user has scrolled the chart sideways.
    const scroller = chartScroll(container);
    Object.defineProperty(scroller, 'scrollLeft', { value: 480, writable: true, configurable: true });
    const listBefore = screen.getByTestId('task-list');
    expect(listBefore.getAttribute('data-expanded')).toBe('phase-P1,phase-P2');
    expect(world.chartMounts).toBe(1);

    // A phase is recoloured elsewhere: the refetch brings new data...
    world.next = { tasks: [task('T1', 'P1', '#00aa00'), task('T2', 'P2', BLUE)], phases: [phase('P1', '#00aa00', 1), phase('P2', BLUE, 2)] };
    emit(SocketEvents.PROJECT_PHASES_UPDATED, { project_id: PROJECT, action: 'recolored', phase_id: 'P1' });
    await vi.waitFor(() => expect(world.refetchTasks).toHaveBeenCalled());
    // ...and a project colour / date change lands in the store (what project-view's handlers do).
    act(() => {
      store.dispatch(mergeProject({ color_code: '#abcdef', start_date: '2026-02-02', end_date: null }));
    });

    // Same chart element, same scroll, same open sections, same preview.
    expect(chartScroll(container)).toBe(scroller);
    // The project start moved from 1 Jan to 2 Feb, so the fitted range now starts at the
    // earliest task (5 Jan): 4 days later at 40px/day. The scroll shifts by the same 160px so
    // the same date stays under the left edge (nothing visibly jumps) — it is not reset.
    expect(scroller.scrollLeft).toBe(480 - 4 * 40);
    expect(world.chartMounts).toBe(1);
    expect(screen.getByTestId('task-list').getAttribute('data-expanded')).toBe('phase-P1,phase-P2');
    expect(JSON.parse(localStorage.getItem(`roadmap-expanded-${PROJECT}-phase`) as string).sort()).toEqual(['phase-P1', 'phase-P2']);
    expect(selectEffectiveTaskColor(store.getState() as never, PROJECT)).toBe('status');
    expect(container.querySelector('[data-task-color-rule]')?.getAttribute('data-task-color-rule')).toBe('status');
  });

  it('shows the project dates from the store, and drops a marker when its date is cleared', () => {
    const { store, container } = mount();
    expect(container.querySelector('[data-testid="project-date-marker-lines"]')).not.toBeNull();
    act(() => {
      store.dispatch(mergeProject({ start_date: null, end_date: null }));
    });
    expect(container.querySelector('[data-testid="project-date-marker-lines"]')).toBeNull();
    act(() => {
      store.dispatch(mergeProject({ end_date: '2026-06-30' }));
    });
    expect(container.querySelector('[data-testid="project-date-marker-lines"]')).not.toBeNull();
  });

  it('after a phase is deleted elsewhere, its tasks move to Unmapped on the next refetch, with no band', async () => {
    const { container } = mount();
    const rowPhase = (id: string) => screen.getByTestId('task-list').querySelector(`[data-row="${id}"]`)?.getAttribute('data-phase');

    // Before: T1 sits in phase P1 and each phase header has a band (P1's and P2's).
    expect(rowPhase('T1')).toBe('P1');
    expect(phaseBands(container)).toBe(2);

    // P1 is deleted: the server now returns T1 with no phase, and P1 is gone from the phase list.
    world.next = { tasks: [task('T1', null, null), task('T2', 'P2', BLUE)], phases: [phase('P2', BLUE, 1)] };
    emit(SocketEvents.PROJECT_PHASES_UPDATED, { project_id: PROJECT, action: 'deleted', phase_id: 'P1' });
    await vi.waitFor(() => expect(world.refetchTasks).toHaveBeenCalled());
    await vi.waitFor(() => expect(rowPhase('T1')).toBe('none'));

    // T1 is now listed under the Unmapped group, P1 is gone, and Unmapped has no band.
    const rows = Array.from(screen.getByTestId('task-list').querySelectorAll('[data-row]')).map(el => el.getAttribute('data-row'));
    expect(rows).not.toContain('phase-P1');
    expect(rows).toContain('phase-unmapped');
    expect(rows.indexOf('phase-unmapped')).toBeLessThan(rows.indexOf('T1'));
    // Only P2 keeps its band; Unmapped has none.
    expect(phaseBands(container)).toBe(1);
  });
});
