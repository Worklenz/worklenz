// #2610: the phase tint must really be drawn behind the Roadmap rows (it was once removed from
// GanttChart while phase-tint.ts and its unit tests kept passing). Rendered, so it fails if the
// wiring is missing.
import React from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import roadmapLayoutPreviewReducer from '@/features/roadmap/roadmap-layout-preview-slice';
import { GanttProvider } from '../../context/gantt-context';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import { getPhaseTint, PHASE_TINT_OPACITY } from '../../utils/phase-tint';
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
  end_date: new Date(2026, 5, 1),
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

const layerOf = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[data-phase-tint-layer]');
const bands = (container: HTMLElement) =>
  Array.from(layerOf(container)?.children ?? []) as HTMLElement[];
const tintedBands = (container: HTMLElement) =>
  bands(container).filter(band => band.hasAttribute('data-phase-tint'));

const tasks = () => [
  phase('red', RED, [task('A', 'red', [task('A-sub', 'red')]), task('B', 'red')]),
  phase('nocolor', undefined, [task('C', 'nocolor')]),
  phase('unmapped', undefined, [task('D', null)]),
];

// The first test pays for the dynamic import of the 3000-line chart, so allow for a cold start.
describe('phase tint on the Roadmap (rendered)', { timeout: 120000 }, () => {
  it('draws a tint band behind a phase header and its task and subtask rows', async () => {
    const container = await mount(tasks(), { expanded: ['phase-red', 'phase-nocolor', 'phase-unmapped', 'A'] });
    const tinted = tintedBands(container);
    // Header + A + A-sub + B.
    expect(tinted).toHaveLength(4);
    const expected = normalised(getPhaseTint(RED, 'light') as string);
    tinted.forEach(band => expect(band.style.backgroundColor).toBe(expected));
  });

  it('draws no tint for Unmapped or for a phase without a colour', async () => {
    const container = await mount(tasks(), { expanded: ['phase-red', 'phase-nocolor', 'phase-unmapped', 'A'] });
    const all = bands(container);
    const tinted = tintedBands(container);
    expect(all.length).toBeGreaterThan(tinted.length);
    // Nothing is tinted with any colour other than the one coloured phase.
    const colors = new Set(tinted.map(band => band.style.backgroundColor));
    expect(colors.size).toBe(1);
  });

  it('keeps one band per rendered row, so bands line up with rows', async () => {
    const container = await mount(tasks(), { expanded: ['phase-red', 'phase-nocolor', 'phase-unmapped', 'A'] });
    const layer = layerOf(container);
    expect(layer).not.toBeNull();
    bands(container).forEach(band => expect(band.style.height).toBe('3rem'));
    // Every rendered row (header, task, subtask, add-task, add-phase) is one inline 3rem block.
    const rowsContainer = container.querySelector('.gantt-timeline-task-row')?.closest('.z-10') as HTMLElement;
    const renderedRows = rowsContainer.querySelectorAll('[style*="height: 3rem"]');
    expect(bands(container)).toHaveLength(renderedRows.length);
    // Tinted rows come first in the list (the red phase is first), then untinted ones.
    const flags = bands(container).map(band => band.hasAttribute('data-phase-tint'));
    expect(flags.slice(0, 4)).toEqual([true, true, true, true]);
    expect(flags[4]).toBe(false);
  });

  it('draws no tint under Status grouping', async () => {
    const container = await mount(tasks(), { groupingMode: 'status' });
    expect(tintedBands(container)).toHaveLength(0);
  });

  it('draws no tint under Priority grouping', async () => {
    const container = await mount(tasks(), { groupingMode: 'priority' });
    expect(tintedBands(container)).toHaveLength(0);
  });

  it('uses the stronger dark-theme opacity in the dark theme', async () => {
    expect(PHASE_TINT_OPACITY.dark).toBeGreaterThan(PHASE_TINT_OPACITY.light);
    const container = await mount(tasks(), { theme: 'dark' });
    const band = tintedBands(container)[0];
    expect(band.style.backgroundColor).toBe(normalised(getPhaseTint(RED, 'dark') as string));
  });

  it('paints the tint under the grid, project markers, rows and bars (first in the DOM, no z-index)', async () => {
    const container = await mount(tasks());
    const layer = layerOf(container) as HTMLElement;
    expect(layer.style.zIndex).toBe('');
    expect(layer.className).toContain('pointer-events-none');
    expect(layer.getAttribute('aria-hidden')).toBe('true');
    // Everything that must paint over it comes after it in the same parent.
    const siblings = Array.from(layer.parentElement?.children ?? []);
    const rows = container.querySelector('.gantt-timeline-task-row')?.closest('.z-10') as HTMLElement;
    expect(siblings.indexOf(layer)).toBeLessThan(siblings.indexOf(rows));
    const grid = siblings.find(el => el !== layer && el.className.includes('flex pointer-events-none')) as HTMLElement;
    expect(siblings.indexOf(layer)).toBeLessThan(siblings.indexOf(grid));
  });
});
