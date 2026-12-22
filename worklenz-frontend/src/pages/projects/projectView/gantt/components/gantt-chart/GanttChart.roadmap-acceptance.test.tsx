// #2610 acceptance, rendered: what a user sees on the Roadmap bars and in the marker header.
//  - bar tooltip names status AND priority (colour is never the only signal)
//  - a task with an empty field gets the neutral grey, not the phase / project colour
//  - recolouring or renaming a status / priority reaches the bars without a remount
//  - project start / end labels render at every zoom level, for one date, both, none
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import roadmapLayoutPreviewReducer, {
  getRoadmapTabKey,
  setPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import { GanttProvider } from '../../context/gantt-context';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import type { GanttTask, GanttViewMode } from '../../types/gantt-types';
import { ProjectDateMarkerHeader } from '../gantt-markers/ProjectDateMarkers';
import { computeProjectDateMarkers, markerStripHeight } from '../gantt-markers/project-date-markers';

vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/hooks/useTaskCreationPermission', () => ({ default: () => ({ canCreateTask: true }) }));
vi.mock('../../services/roadmap-api.service', () => ({ useUpdateTaskDatesMutation: () => [vi.fn(), { isLoading: false }] }));
vi.mock('../gantt-markers/ProjectDateMarkers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProjectDateMarkers: () => ({ markers: [] }),
}));
// A translator that really interpolates {{x}}, so tooltip text can be asserted.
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

const PROJECT_COLOR = '#222222';
const PHASE_COLOR = '#3b7ad4';

const phaseWith = (children: GanttTask[]): GanttTask => ({
  id: 'phase-0',
  name: 'Phase 0',
  start_date: new Date(2026, 0, 1),
  end_date: new Date(2026, 5, 1),
  progress: 0,
  type: 'milestone',
  is_milestone: true,
  phase_id: 'p0',
  color: PHASE_COLOR,
  expanded: true,
  children,
});
const taskWith = (id: string, overrides: Partial<GanttTask> = {}): GanttTask => ({
  id,
  name: id,
  start_date: new Date(2026, 0, 5),
  end_date: new Date(2026, 0, 12),
  progress: 0,
  type: 'task',
  phase_id: 'p0',
  phase_color: PHASE_COLOR,
  children: [],
  ...overrides,
});

const range = { start: new Date(2025, 11, 1), end: new Date(2026, 6, 1) };

const mount = async (tasks: GanttTask[]) => {
  const { default: GanttChart } = await import('./GanttChart');
  const store = configureStore({
    reducer: {
      roadmapLayoutPreviewReducer,
      themeReducer: (s = { mode: 'light' }) => s,
      projectReducer: (s = { project: { color_code: PROJECT_COLOR } }) => s,
    },
  });
  const calc = new UnifiedTimelineCalculator('week', range, 20);
  const containerRef = React.createRef<HTMLDivElement>();
  const tree = (list: GanttTask[]) => (
    <Provider store={store}>
      <GanttProvider
        value={{
          tasks: list,
          phases: [],
          viewMode: 'week',
          groupingMode: 'phase',
          projectId: 'p1',
          dateRange: range,
          onRefresh: () => {},
          timelineCalculator: calc,
          shouldScroll: true,
        }}
      >
        <GanttChart
          tasks={list}
          viewMode="week"
          containerRef={containerRef}
          dateRange={range}
          expandedTasks={new Set(list.map(t => t.id))}
          projectId="p1"
        />
      </GanttProvider>
    </Provider>
  );
  const view = render(tree(tasks));
  return {
    store,
    container: view.container,
    rerenderWith: (list: GanttTask[]) => view.rerender(tree(list)),
  };
};

const barOf = (container: HTMLElement, name: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('.gantt-task-bar')).find(bar =>
    (bar.getAttribute('title') ?? '').startsWith(`${name} -`)
  ) as HTMLElement;
const fill = (bar: HTMLElement, rule: string) => bar.style.getPropertyValue(`--gantt-bar-fill-${rule}`);

describe('task bars (rendered)', () => {
  it('the tooltip lists status and priority by name', async () => {
    const { container } = await mount([
      phaseWith([taskWith('Full', { status: 'Doing', priority: 'High', status_color: '#faad14', priority_color: '#ff4d4f' })]),
    ]);
    const title = barOf(container, 'Full').getAttribute('title') as string;
    expect(title).toContain('Status: Doing');
    expect(title).toContain('Priority: High');
  });

  it('leaves out a line for an empty field rather than printing "Status: "', async () => {
    const { container } = await mount([phaseWith([taskWith('NoPrio', { status: 'Doing', priority: '' })])]);
    const title = barOf(container, 'NoPrio').getAttribute('title') as string;
    expect(title).toContain('Status: Doing');
    expect(title).not.toContain('Priority');
  });

  it('an empty status / priority colour gets the neutral grey, never the phase or project colour', async () => {
    const { container } = await mount([phaseWith([taskWith('Bare', { status: 'Doing', priority: 'High' })])]);
    const bar = barOf(container, 'Bare');
    const neutral = fill(bar, 'status');
    expect(neutral).toBeTruthy();
    expect(fill(bar, 'priority')).toBe(neutral); // same grey for both fields (theme text-tertiary token)
    expect(neutral).not.toBe(PHASE_COLOR);
    expect(neutral).not.toBe(PROJECT_COLOR);
    expect(fill(bar, 'status')).not.toBe(PHASE_COLOR);
    expect(fill(bar, 'status')).not.toBe(PROJECT_COLOR);
    // The other rules are unaffected by the empty field.
    expect(fill(bar, 'default')).toBe(PROJECT_COLOR);
    expect(fill(bar, 'phase')).toBe(PHASE_COLOR);
  });

  it('recolouring a status or priority moves the bar to the new colour, and renaming updates the tooltip', async () => {
    const before = [
      phaseWith([
        taskWith('Task A', { status: 'Doing', status_color: '#faad14', priority: 'High', priority_color: '#ff4d4f' }),
      ]),
    ];
    const { container, rerenderWith, store } = await mount(before);
    const bar = barOf(container, 'Task A');
    expect(fill(bar, 'status')).toBe('#faad14');
    expect(fill(bar, 'priority')).toBe('#ff4d4f');

    // Same task, status renamed and both colours changed upstream.
    rerenderWith([
      phaseWith([
        taskWith('Task A', { status: 'In progress', status_color: '#13c2c2', priority: 'Urgent', priority_color: '#722ed1' }),
      ]),
    ]);
    const after = barOf(container, 'Task A');
    expect(after).toBe(bar); // updated in place
    expect(fill(after, 'status')).toBe('#13c2c2');
    expect(fill(after, 'priority')).toBe('#722ed1');
    const title = after.getAttribute('title') as string;
    expect(title).toContain('Status: In progress');
    expect(title).toContain('Priority: Urgent');
    expect(title).not.toContain('Doing');

    // The active rule still picks the new colour (rule switch is CSS-only).
    await act(async () => {
      store.dispatch(setPreviewTaskColor({ tabKey: getRoadmapTabKey('p1'), rule: 'status' }));
    });
    expect((container.querySelector('[data-task-color-rule]') as HTMLElement).dataset.taskColorRule).toBe('status');
  });
});

// ------------------------------------------------------------------------------------------------
describe('project date markers (rendered header)', () => {
  const MODES: Array<[GanttViewMode, number]> = [
    ['day', 40],
    ['week', 20],
    ['month', 4],
    ['quarter', 1.5],
    ['year', 0.4],
  ];
  const wide = { start: new Date(2025, 0, 1), end: new Date(2028, 11, 31, 23, 59, 59, 999) };
  const START = new Date(2026, 0, 6);
  const END = new Date(2026, 1, 28);
  const labels = { start: 'Project start · 6 Jan', end: 'Project end · 28 Feb' };

  const header = (mode: GanttViewMode, px: number, s: Date | null, e: Date | null) => {
    const calc = new UnifiedTimelineCalculator(mode, wide, px);
    const markers = computeProjectDateMarkers({
      calculator: calc,
      totalWidth: calc.getTotalWidth(),
      startDate: s,
      endDate: e,
      labels,
    });
    return render(
      <ProjectDateMarkerHeader markers={markers} height={markerStripHeight(markers)} width={calc.getTotalWidth()} />
    );
  };

  it.each(MODES)('%s: both labels are rendered, each beside its own dot', (mode, px) => {
    header(mode, px, START, END);
    expect(screen.getByTestId('project-start-label').textContent).toBe(labels.start);
    expect(screen.getByTestId('project-end-label').textContent).toBe(labels.end);
    expect(screen.getByTestId('project-start-dot')).toBeTruthy();
    expect(screen.getByTestId('project-end-dot')).toBeTruthy();
  });

  it.each(MODES)('%s: only the start is shown when only the start is set', (mode, px) => {
    header(mode, px, START, null);
    expect(screen.getByTestId('project-start-label')).toBeTruthy();
    expect(screen.queryByTestId('project-end-label')).toBeNull();
  });

  it.each(MODES)('%s: only the end is shown when only the end is set', (mode, px) => {
    header(mode, px, null, END);
    expect(screen.getByTestId('project-end-label')).toBeTruthy();
    expect(screen.queryByTestId('project-start-label')).toBeNull();
  });

  it.each(MODES)('%s: no dates renders no header strip at all', (mode, px) => {
    header(mode, px, null, null);
    expect(screen.queryByTestId('project-date-marker-header')).toBeNull();
  });

  it.each(MODES)('%s: same day shows both labels on separate rows', (mode, px) => {
    const day = new Date(2026, 2, 10);
    header(mode, px, day, day);
    const top = (id: string) => parseInt(screen.getByTestId(id).style.top, 10);
    expect(screen.getByTestId('project-start-label').textContent).toBe(labels.start);
    expect(screen.getByTestId('project-end-label').textContent).toBe(labels.end);
    expect(top('project-start-label')).not.toBe(top('project-end-label'));
  });
});
