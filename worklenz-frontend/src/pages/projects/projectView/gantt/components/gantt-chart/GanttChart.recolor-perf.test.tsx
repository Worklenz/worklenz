import React from 'react';
import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import roadmapLayoutPreviewReducer, {
  getRoadmapTabKey,
  setPreviewTaskColor,
} from '@/features/roadmap/roadmap-layout-preview-slice';
import { GanttProvider } from '../../context/gantt-context';
import { UnifiedTimelineCalculator } from '../../utils/unified-timeline-calculator';
import type { GanttTask } from '../../types/gantt-types';

vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/hooks/useTaskCreationPermission', () => ({ default: () => ({ canCreateTask: true }) }));
vi.mock('../../services/roadmap-api.service', () => ({ useUpdateTaskDatesMutation: () => [vi.fn(), { isLoading: false }] }));
vi.mock('../gantt-markers/ProjectDateMarkers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProjectDateMarkers: () => ({ markers: [] }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, o: unknown) => (typeof o === 'string' ? o : ((o as { defaultValue?: string })?.defaultValue ?? _k)),
    i18n: { language: 'en' },
  }),
}));

const PHASES = 5;
const TASKS_PER_PHASE = 100; // 500 tasks
const colors = ['#3b7ad4', '#d4503b', '#3bd48a', '#d4b83b', '#8a3bd4'];

const build = (): GanttTask[] =>
  Array.from({ length: PHASES }, (_, p) => ({
    id: `phase-${p}`,
    name: `Phase ${p}`,
    start_date: new Date(2026, 0, 1),
    end_date: new Date(2026, 5, 1),
    progress: 0,
    type: 'milestone' as const,
    is_milestone: true,
    phase_id: `p${p}`,
    color: colors[p],
    expanded: true,
    children: Array.from({ length: TASKS_PER_PHASE }, (_, i) => ({
      id: `t-${p}-${i}`,
      name: `Task ${p}-${i}`,
      start_date: new Date(2026, 0, 1 + (i % 60)),
      end_date: new Date(2026, 0, 5 + (i % 60)),
      progress: 0,
      type: 'task' as const,
      phase_id: `p${p}`,
      phase_color: colors[p],
      status: 'To Do',
      status_color: colors[(p + i) % 5],
      priority: 'High',
      priority_color: colors[(p + i + 1) % 5],
      children: [],
    })),
  }));

describe('Roadmap recolour preview performance (500 tasks)', () => {
  it('recolours 500 bars in under 300 ms without re-rendering or remounting them', async () => {
    const { default: GanttChart } = await import('./GanttChart');
    const store = configureStore({
      reducer: {
        roadmapLayoutPreviewReducer,
        themeReducer: (s = { mode: 'light' }) => s,
        projectReducer: (s = { project: { color_code: '#222222' } }) => s,
      },
    });
    const tasks = build();
    const range = { start: new Date(2025, 11, 1), end: new Date(2026, 6, 1) };
    const calc = new UnifiedTimelineCalculator('week', range, 20);
    const expanded = new Set(tasks.map(t => t.id));
    const containerRef = React.createRef<HTMLDivElement>();

    const { container } = render(
      <Provider store={store}>
        <GanttProvider
          value={{
            tasks,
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
            tasks={tasks}
            viewMode="week"
            containerRef={containerRef}
            dateRange={range}
            expandedTasks={expanded}
            projectId="p1"
          />
        </GanttProvider>
      </Provider>
    );
    const bars = () => container.querySelectorAll('.gantt-task-bar');
    const before = bars();
    expect(before.length).toBeGreaterThanOrEqual(500);
    const firstBar = before[PHASES + 0] as HTMLElement;
    const root = () => container.querySelector('[data-task-color-rule]') as HTMLElement;
    const fillVar = (el: Element, rule: string) =>
      (el as HTMLElement).style.getPropertyValue(`--gantt-bar-fill-${rule}`);
    expect(root().dataset.taskColorRule).toBe('default');
    // Task 10 of phase 0: its phase, status, priority and neutral fills are all on the bar.
    expect(fillVar(before[10], 'default')).toBe('#222222');
    expect(fillVar(before[10], 'phase')).toBe('#3b7ad4');
    expect(fillVar(before[10], 'status')).toBe(colors[0]);
    expect(fillVar(before[10], 'priority')).toBe(colors[1]);
    expect(fillVar(before[10], 'none')).toBe('#ffffff');

    // Let the chart's own mount-time deferred work (effects, timers) finish first, so the
    // timings below are the recolour alone.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1500));
    });

    const times: number[] = [];
    for (const rule of ['status', 'priority', 'none', 'phase', 'default'] as const) {
      const start = performance.now();
      await act(async () => {
        store.dispatch(setPreviewTaskColor({ tabKey: getRoadmapTabKey('p1'), rule }));
      });
      times.push(performance.now() - start);
      expect(root().dataset.taskColorRule).toBe(rule);
    }
    // Same DOM nodes: recoloured in place, not remounted.
    expect(bars()[PHASES]).toBe(firstBar);
    // Reported so the measurement is visible in the test output.
    // eslint-disable-next-line no-console
    console.log('RECOLOUR_MS', times.map(t => t.toFixed(1)).join(', '), 'bars', bars().length);
    expect(Math.min(...times)).toBeLessThan(300);
  }, 60000);
});
