// #2610: the phase band must really be drawn on the phase header row (the tint was once removed from
// GanttChart while phase-tint.ts and its unit tests kept passing). Rendered, so it fails if the
// wiring is missing. The band runs from the phase's start date to its end date, on the header row only.
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import roadmapLayoutPreviewReducer from '@/features/roadmap/roadmap-layout-preview-slice';
import { GanttProvider } from '../../context/gantt-context';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import { getPhaseBand, PHASE_BAND_OPACITY } from '../../utils/phase-tint';
import type { GanttGroupingMode, GanttTask } from '../../types/gantt-types';

vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/hooks/useTaskCreationPermission', () => ({ default: () => ({ canCreateTask: true }) }));
vi.mock('../../services/roadmap-api.service', () => ({
  useUpdateTaskDatesMutation: () => [vi.fn(), { isLoading: false }],
}));
vi.mock('../gantt-markers/ProjectDateMarkers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProjectDateMarkers: () => ({ markers: [] }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, second?: unknown) =>
      typeof second === 'string' ? second : ((second as { defaultValue?: string })?.defaultValue ?? key),
    i18n: { language: 'en' },
  }),
}));

const RED = '#d43b3b';
const BLUE = '#3b7ad4';

const phase = (id: string, color: string | undefined, children: GanttTask[]): GanttTask => ({
  id: `phase-${id}`,
  name: id,
  start_date: new Date(2026, 0, 1),
  end_date: new Date(2026, 2, 1),
  progress: 0,
  type: 'milestone',
  is_milestone: true,
  phase_id: id === 'unmapped' ? null : id,
  color,
  expanded: true,
  children,
});
const task = (id: string, phaseId: string | null, children: GanttTask[] = []): GanttTask => ({
  id,
  name: id,
  start_date: new Date(2026, 0, 5),
  end_date: new Date(2026, 0, 12),
  progress: 0,
  type: 'task',
  phase_id: phaseId,
  children,
});

const range = { start: new Date(2025, 11, 1), end: new Date(2026, 6, 1) };

const mount = async (
  tasks: GanttTask[],
  options: { groupingMode?: GanttGroupingMode; theme?: 'light' | 'dark'; expanded?: string[] } = {}
) => {
  const { default: GanttChart } = await import('./GanttChart');
  const { groupingMode = 'phase', theme = 'light', expanded } = options;
  const store = configureStore({
    reducer: {
      roadmapLayoutPreviewReducer,
      themeReducer: (s = { mode: theme }) => s,
      projectReducer: (s = { project: { color_code: '#222222' } }) => s,
    },
  });
  const calc = new UnifiedTimelineCalculator('week', range, 20);
  const containerRef = React.createRef<HTMLDivElement>();
  const { container } = render(
    <Provider store={store}>
      <GanttProvider
        value={{
          tasks,
          phases: [],
          viewMode: 'week',
          groupingMode,
          projectId: 'p1',
          dateRange: range,
          onRefresh: () => {},
          timelineCalculator: calc,
          shouldScroll: true,
        }}
      >
        <GanttChart
          tasks={tasks}
          viewMode="week"
          containerRef={containerRef}
          dateRange={range}
          expandedTasks={new Set(expanded ?? tasks.map(t => t.id))}
          projectId="p1"
        />
      </GanttProvider>
    </Provider>
  );
  return container;
};

/** The colour a browser would report for `value`, so it compares equal to what jsdom reads back. */
const normalised = (value: string) => {
  const el = document.createElement('div');
  el.style.backgroundColor = value;
  return el.style.backgroundColor;
};

const spans = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>('[data-phase-span]'));
const rowOf = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`[data-dependency-task-id="${id}"]`) as HTMLElement;

const tasks = () => [
  phase('red', RED, [task('A', 'red', [task('A-sub', 'red')]), task('B', 'red')]),
  phase('nocolor', undefined, [task('C', 'nocolor')]),
  phase('unmapped', undefined, [task('D', null)]),
];
const ALL = ['phase-red', 'phase-nocolor', 'phase-unmapped', 'A'];

// The first test pays for the dynamic import of the 3000-line chart, so allow for a cold start.
describe('phase band on the Roadmap (rendered)', { timeout: 120000 }, () => {
  it('draws one band, on the coloured phase header row only', async () => {
    const container = await mount(tasks(), { expanded: ALL });
    const found = spans(container);
    expect(found).toHaveLength(1);
    expect(rowOf(container, 'phase-red').contains(found[0])).toBe(true);
    // No tint on task or subtask rows, and no full-row layer.
    for (const id of ['A', 'A-sub', 'B', 'C', 'D', 'phase-nocolor', 'phase-unmapped']) {
      const row = rowOf(container, id);
      if (row) expect(row.querySelector('[data-phase-span]')).toBeNull();
    }
    expect(container.querySelector('[data-phase-tint-layer]')).toBeNull();
    expect(container.querySelector('[data-phase-tint]')).toBeNull();
  });

  it('starts at the phase start date and ends at its end date', async () => {
    const container = await mount(tasks(), { expanded: ALL });
    const calc = new UnifiedTimelineCalculator('week', range, 20);
    const expected = calc.calculateTaskPosition(new Date(2026, 0, 1), new Date(2026, 2, 1));
    const band = spans(container)[0];
    expect(band.style.left).toBe(`${expected.left}px`);
    expect(band.style.width).toBe(`${expected.width}px`);
    // A different end date gives a different width.
    const shorter = await mount(
      [{ ...tasks()[0], end_date: new Date(2026, 1, 1) }, ...tasks().slice(1)],
      { expanded: ALL }
    );
    const narrow = spans(shorter).at(-1) as HTMLElement;
    expect(parseFloat(narrow.style.width)).toBeLessThan(parseFloat(band.style.width));
  });

  it('is a tinted bar with a solid line on top, in the phase colour', async () => {
    const container = await mount(tasks(), { expanded: ALL });
    const band = spans(container)[0];
    const colours = getPhaseBand(RED, 'light')!;
    expect(band.style.backgroundColor).toBe(normalised(colours.fill));
    expect(band.style.borderTopWidth).toBe('2px');
    expect(band.style.borderTopColor).toBe(normalised(colours.line));
    expect(band.className).toContain('pointer-events-none');
    // Not a task bar, so the dependency-line lookup never picks it up.
    expect(band.className).not.toContain('gantt-phase-bar');
    expect(band.className).not.toContain('gantt-task-bar');
  });

  it('draws no band for a phase without dates', async () => {
    const dateless = [{ ...tasks()[0], start_date: null, end_date: null }, ...tasks().slice(1)];
    expect(spans(await mount(dateless, { expanded: ALL }))).toHaveLength(0);
  });

  it.each(['status', 'priority'] as const)('draws no band under %s grouping', async mode => {
    expect(spans(await mount(tasks(), { groupingMode: mode }))).toHaveLength(0);
  });

  it('uses the stronger dark-theme opacity in the dark theme', async () => {
    expect(PHASE_BAND_OPACITY.dark).toBeGreaterThan(PHASE_BAND_OPACITY.light);
    const container = await mount(tasks(), { theme: 'dark', expanded: ALL });
    expect(spans(container)[0].style.backgroundColor).toBe(normalised(getPhaseBand(RED, 'dark')!.fill));
  });
});
