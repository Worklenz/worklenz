// Roadmap task list columns: Assignee / Start date / Duration next to Task name.
import React from 'react';
import { render, screen, within, fireEvent, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { Provider } from 'react-redux';
import type { GanttTask } from '../../types/gantt-types';
import { formatDuration, formatStartDate } from './task-list-cells';
import { COLUMN_MIN_WIDTH, getColumnsStorageKey, readColumnPrefs } from './task-list-columns';

vi.mock('@/hooks/useAuth', () => ({ useAuthService: () => ({ getCurrentSession: () => ({}) }) }));
vi.mock('@/utils/subscription-utils', () => ({ canUseFeature: () => true }));
vi.mock('@/hooks/useTaskCreationPermission', () => ({ default: () => ({ canCreateTask: true }) }));
vi.mock('../../../../../../socket/socketContext', () => ({
  useSocket: () => ({ socket: null, connected: false }),
}));
vi.mock('../gantt-markers/ProjectDateMarkers', async importOriginal => ({
  ...(await importOriginal<object>()),
  useProjectDateMarkers: () => ({ stripHeight: 0, markers: [] }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, second?: unknown) =>
      typeof second === 'string' ? second : ((second as { defaultValue?: string })?.defaultValue ?? key),
    i18n: { language: 'en-GB' },
  }),
}));

import GanttTaskList from './GanttTaskList';

const PROJECT = 'proj-1';
const d = (y: number, m: number, day: number) => new Date(y, m - 1, day);
const people = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    team_member_id: `m${i}`,
    assignee_name: `Person ${i + 1}`,
    avatar_url: null,
  }));

const task = (id: string, overrides: Partial<GanttTask> = {}): GanttTask =>
  ({
    id,
    name: id,
    start_date: d(2026, 1, 6),
    end_date: d(2026, 1, 10),
    progress: 0,
    type: 'task',
    parent_phase_id: 'P1',
    assignees: [],
    ...overrides,
  }) as GanttTask;

const phase = (children: GanttTask[], overrides: Partial<GanttTask> = {}): GanttTask =>
  ({
    id: 'phase-P1',
    name: 'Phase 1',
    start_date: d(2026, 1, 1),
    end_date: d(2026, 1, 31),
    progress: 0,
    type: 'milestone',
    is_milestone: true,
    phase_id: 'P1',
    children,
    ...overrides,
  }) as GanttTask;

const store = () =>
  configureStore({
    reducer: {
      themeReducer: (s = { mode: 'light' }) => s,
      auth: (s = { user: { id: 'u1' } }) => s,
    },
  });

const mount = (tasks: GanttTask[], expanded: string[] = ['phase-P1']) =>
  render(
    <Provider store={store()}>
      <GanttTaskList
        tasks={tasks}
        projectId={PROJECT}
        viewMode={'day' as never}
        expandedTasks={new Set(expanded)}
        onExpandedTasksChange={() => {}}
        onPhaseClick={() => {}}
        onTaskClick={() => {}}
      />
    </Provider>
  );

const rowOf = (name: string) => screen.getByTitle(name).closest('.group') as HTMLElement;

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('cell formatting', () => {
  it('formats a normal task (inclusive days, locale short date)', () => {
    const t = task('a');
    expect(formatStartDate(t, 'en-GB')).toBe('6 Jan 2026');
    expect(formatDuration(t)).toBe('5d');
  });
  it('one-day task is 1d', () => {
    expect(formatDuration(task('a', { start_date: d(2026, 3, 3), end_date: d(2026, 3, 3) }))).toBe('1d');
  });
  it('milestone (one date) is 0d and still shows its date', () => {
    const m = task('a', { start_date: d(2026, 2, 2), end_date: null });
    expect(formatDuration(m)).toBe('0d');
    expect(formatStartDate(m, 'en-GB')).toBe('2 Feb 2026');
  });
  it('unscheduled task shows dashes', () => {
    const u = task('a', { start_date: null, end_date: null });
    expect(formatStartDate(u, 'en-GB')).toBe('–');
    expect(formatDuration(u)).toBe('–');
  });
  it('undated parent with dated subtasks derives Start and Duration from subtasks', () => {
    const parent = task('parent', {
      start_date: null,
      end_date: null,
      children: [
        task('c1', { start_date: d(2026, 1, 6), end_date: d(2026, 1, 8) }),
        task('c2', { start_date: d(2026, 1, 10), end_date: d(2026, 1, 12) }),
      ],
    });
    expect(formatStartDate(parent, 'en-GB')).toBe('6 Jan 2026');
    expect(formatDuration(parent)).toBe('7d');
  });
});

describe('GanttTaskList columns', () => {
  it.each([
    [0, 0, null],
    [1, 1, null],
    [3, 3, null],
    [5, 3, '+2'],
  ])('%i assignees -> %i avatars, overflow %s', (count, avatars, overflow) => {
    mount([phase([task('t1', { assignees: people(count) as never })])]);
    const cell = rowOf('t1').querySelector('[data-column="assignee"]') as HTMLElement;
    expect(cell.querySelectorAll('[data-testid="assignee-avatars"] > div').length).toBe(avatars);
    if (overflow) expect(within(cell).getByTestId('assignee-overflow')).toHaveTextContent(overflow);
    else expect(within(cell).queryByTestId('assignee-overflow')).toBeNull();
  });

  it('shows start and duration for tasks; phase header keeps its date pill', () => {
    mount([
      phase([
        task('normal'),
        task('oneday', { start_date: d(2026, 3, 3), end_date: d(2026, 3, 3) }),
        task('milestone', { start_date: d(2026, 2, 2), end_date: null }),
        task('unscheduled', { start_date: null, end_date: null }),
      ]),
    ]);
    const cells = (name: string) => [
      within(rowOf(name)).getByTestId('start-cell').textContent,
      within(rowOf(name)).getByTestId('duration-cell').textContent,
    ];
    expect(cells('normal')).toEqual(['6 Jan 2026', '5d']);
    expect(cells('oneday')).toEqual(['3 Mar 2026', '1d']);
    expect(cells('milestone')).toEqual(['2 Feb 2026', '0d']);
    expect(cells('unscheduled')).toEqual(['–', '–']);
    // Phase header keeps its original range pill; Start/Duration cells and assignee stay empty.
    const header = within(rowOf('Phase 1'));
    expect(header.getByText('Jan 1, 2026 - Jan 31, 2026')).toBeInTheDocument();
    expect(header.queryByTestId('start-cell')).toBeNull();
    expect(header.queryByTestId('duration-cell')).toBeNull();
    expect(rowOf('Phase 1').querySelector('[data-testid="assignee-avatars"]')).toBeNull();
  });

  it('hiding a column persists after reload', () => {
    const first = mount([phase([task('t1')])]);
    fireEvent.click(screen.getByLabelText('Columns'));
    fireEvent.click(screen.getByLabelText('Duration'));
    expect(screen.queryAllByTestId('duration-cell')).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(getColumnsStorageKey(PROJECT)) as string).visible.duration).toBe(false);
    first.unmount();

    mount([phase([task('t1')])]);
    expect(screen.queryAllByTestId('duration-cell')).toHaveLength(0);
    expect(screen.getAllByTestId('start-cell').length).toBeGreaterThan(0);
  });

  it('clamps stored widths to the minimums', () => {
    localStorage.setItem(
      getColumnsStorageKey(PROJECT),
      JSON.stringify({ widths: { assignee: 10, startDate: 500, duration: 1 } })
    );
    const prefs = readColumnPrefs(PROJECT);
    expect(prefs.widths.assignee).toBe(COLUMN_MIN_WIDTH.assignee);
    expect(prefs.widths.startDate).toBe(500);
    expect(prefs.widths.duration).toBe(COLUMN_MIN_WIDTH.duration);
  });

  it('rows share the header grid template and keep the h-12 timeline row height', () => {
    const tasks = [phase([task('t1'), task('t2')])];
    const { unmount } = mount(tasks);
    const template = (screen.getByTestId('gantt-task-list-header') as HTMLElement).style.gridTemplateColumns;
    for (const name of ['Phase 1', 't1', 't2']) {
      const row = rowOf(name);
      expect(row.style.gridTemplateColumns).toBe(template);
      expect(row).toHaveClass('h-12');
    }
    // Expanded: phase + 2 tasks + trailing Add Task row + Add New Phase row, all h-12.
    const expandedRows = document.querySelectorAll('.h-12');
    expect(expandedRows.length).toBe(5);
    unmount();

    // Collapsed: only the phase row and the Add New Phase row remain.
    mount(tasks, []);
    expect(document.querySelectorAll('.h-12').length).toBe(2);
  });

  it('resizing a column edge widens it but never below its minimum', () => {
    mount([phase([task('t1')])]);
    const handle = screen.getByTestId('resize-duration');
    const header = () => (screen.getByTestId('gantt-task-list-header') as HTMLElement).style.gridTemplateColumns;
    // jsdom has no PointerEvent, so dispatch mouse events under the pointer event names.
    fireEvent(handle, new MouseEvent('pointerdown', { clientX: 500, bubbles: true }));
    fireEvent(document, new MouseEvent('pointermove', { clientX: 100 })); // 80 - 400 -> clamped to min
    expect(header()).toMatch(/ 70px$/);
    fireEvent(document, new MouseEvent('pointermove', { clientX: 540 })); // 80 + 40
    expect(header()).toMatch(/ 120px$/);
    fireEvent(document, new MouseEvent('pointerup'));
    expect(JSON.parse(localStorage.getItem(getColumnsStorageKey(PROJECT)) as string).widths.duration).toBe(120);
  });
});
