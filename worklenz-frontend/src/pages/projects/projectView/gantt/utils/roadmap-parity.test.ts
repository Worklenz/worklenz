// #2610: the export must show what the screen shows. Both are built from the SAME task list;
// this file compares the on-screen resolvers (resolveTaskBarColor, buildPhaseRowTints,
// parseProjectDate) with the rows the export builder sends to the file renderer.
import { describe, expect, it } from 'vitest';
import type { GanttTask } from '../types/gantt-types';
import { buildRoadmapExportRows, EXPORT_NEUTRAL_COLOR, EXPORT_NONE_COLOR } from './roadmap-export';
import { buildPhaseRowTints, getPhaseTintHex } from './phase-tint';
import { resolveTaskBarColor, TASK_COLOR_RULES } from './task-bar-color';
import { formatDateLocal } from './date-utils';
import { parseProjectDate } from '../components/gantt-markers/project-date-markers';

const PROJECT = '#1890ff';
const base = (o: Partial<GanttTask>): GanttTask => ({
  id: 'x', name: 'x', start_date: new Date(2026, 2, 2), end_date: new Date(2026, 2, 9), progress: 0, type: 'task', dependencies: [], ...o,
});
const header = (id: string, name: string, color: string | undefined, phaseId: string | null): GanttTask =>
  base({ id: `phase-${id}`, name, type: 'milestone', is_milestone: true, color, phase_id: phaseId, start_date: null, end_date: null });

const sub = base({ id: 's1', name: 'Sub', status: 'Doing', status_color: '#13c2c2', priority: 'Low', priority_color: '#1677ff' });
// The Gantt list is flat: a section header, then its tasks as siblings; subtasks nest on the task.
const tree = (): GanttTask[] => [
  header('a', 'Alpha', '#52c41a', 'a'),
  base({ id: 't1', name: 'T1', phase_id: 'a', phase_color: '#52c41a', status: 'Doing', status_color: '#faad14', priority: 'High', priority_color: '#ff4d4f', children: [sub] }),
  base({ id: 't2', name: 'T2', phase_id: 'a', phase_color: '#52c41a', status: 'To Do', priority: 'High' }), // no status colour
  header('b', 'Beta (no colour)', undefined, 'b'),
  base({ id: 't3', name: 'T3', phase_id: 'b', status: 'Done', status_color: '#722ed1', priority: 'Low', priority_color: '#fa8c16' }),
  header('unmapped', 'Unmapped', undefined, null),
  base({ id: 't4', name: 'T4', phase_id: null, status: 'Done', status_color: '#722ed1' }),
];
const flatten = (tasks: GanttTask[]): GanttTask[] => tasks.flatMap(t => [t, ...(t.children ?? [])]);
// Flatten an on-screen rgba(r,g,b,a) tint onto white, the way a PDF has to.
const flattenRgba = (rgba: string | null): string | null => {
  if (!rgba) return null;
  const [r, g, b, a] = rgba.match(/[\d.]+/g)!.map(Number);
  const ch = (v: number) => Math.round(v * a + 255 * (1 - a)).toString(16).padStart(2, '0');
  return `#${ch(r)}${ch(g)}${ch(b)}`;
};

describe('export colours equal on-screen colours', () => {
  it.each(TASK_COLOR_RULES)('%s rule: every task and subtask row gets the colour the bar resolves to', rule => {
    const tasks = tree();
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: rule, projectColor: PROJECT });
    const bars = flatten(tasks).filter(t => !t.is_milestone);
    const exported = rows.filter(r => r.kind !== 'group');
    expect(exported.map(r => r.name)).toEqual(bars.map(b => b.name));
    exported.forEach((row, i) => {
      const bar = bars[i];
      const parentPhaseColor = bar.id === 's1' ? '#52c41a' : bar.phase_color; // subtask inherits its parent's phase
      const onScreen = resolveTaskBarColor({ ...bar, phase_color: bar.phase_color ?? parentPhaseColor }, rule, {
        projectColor: PROJECT,
        neutralColor: EXPORT_NEUTRAL_COLOR,
        noneColor: EXPORT_NONE_COLOR,
      });
      expect(row.color).toBe(onScreen.toLowerCase());
    });
  });

  it('a task with an empty status colour is neutral grey in the file, as on screen', () => {
    const rows = buildRoadmapExportRows(tree(), { groupBy: 'phase', colorRule: 'status', projectColor: PROJECT });
    expect(rows.find(r => r.name === 'T2')!.color).toBe(EXPORT_NEUTRAL_COLOR);
  });

  it('phase header rows keep the phase colour under every rule', () => {
    for (const rule of TASK_COLOR_RULES) {
      const rows = buildRoadmapExportRows(tree(), { groupBy: 'phase', colorRule: rule, projectColor: PROJECT });
      expect(rows.find(r => r.name === 'Alpha')!.color).toBe('#52c41a');
    }
  });
});

describe('export tint equals on-screen tint', () => {
  it('Phase grouping: same rows tinted, same colour (screen light tint flattened on white)', () => {
    const tasks = tree();
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: 'status', projectColor: PROJECT });
    // Screen order: header, t1, s1 (expanded), t2, header, t3, header, t4. Export has no add-task rows.
    const screen = buildPhaseRowTints(tasks, {
      groupingMode: 'phase',
      themeMode: 'light',
      expandedTasks: new Set(['t1']),
    });
    // Screen rows: Alpha, T1, Sub (expanded), T2, Beta, T3, Unmapped, T4.
    expect(screen.slice(0, 4)).toEqual(Array(4).fill('rgba(82, 196, 26, 0.08)'));
    expect(screen.slice(4)).toEqual(Array(4).fill(null));
    const exportTintByName = new Map(rows.map(r => [r.name, r.tint ?? null]));
    expect(exportTintByName.get('Alpha')).toBe(flattenRgba('rgba(82, 196, 26, 0.08)'));
    expect(exportTintByName.get('T1')).toBe(exportTintByName.get('Alpha'));
    expect(exportTintByName.get('Sub')).toBe(exportTintByName.get('Alpha'));
    expect(exportTintByName.get('T2')).toBe(exportTintByName.get('Alpha'));
    expect(screen[0]).toBe('rgba(82, 196, 26, 0.08)');
    expect(flattenRgba(screen[0])).toBe(exportTintByName.get('Alpha'));
    expect(exportTintByName.get('Alpha')).toBe(getPhaseTintHex('#52c41a'));
  });

  it('a phase with no colour is untinted in both', () => {
    const tasks = tree();
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: 'status' });
    for (const name of ['Beta (no colour)', 'T3']) expect(rows.find(r => r.name === name)!.tint ?? null).toBeNull();
  });

  it('Unmapped (which never has a colour) is untinted in both', () => {
    const tasks = tree();
    const screen = buildPhaseRowTints(tasks.slice(5), { groupingMode: 'phase', themeMode: 'light' });
    expect(screen).toEqual([null, null]);
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: 'status' });
    expect(rows.find(r => r.name === 'Unmapped')!.tint ?? null).toBeNull();
    expect(rows.find(r => r.name === 'T4')!.tint ?? null).toBeNull();
  });

  // KNOWN GAP (not reachable today: the Unmapped header is built with color: undefined).
  // Screen: buildPhaseRowTints keys the tint on phase_id, so Unmapped (phase_id null) is never
  // tinted. Export: buildRoadmapExportRows tints from the header colour alone. If Unmapped ever
  // gets a colour the file would tint rows the screen does not. it.fails flips to a failure,
  // and so reminds you to delete this marker, the day the export is fixed.
  it.fails('Unmapped given a colour: export should still leave it untinted, like the screen', () => {
    const tasks = tree();
    tasks[5].color = '#ff0000';
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: 'status' });
    expect(rows.find(r => r.name === 'Unmapped')!.tint ?? null).toBeNull();
    expect(rows.find(r => r.name === 'T4')!.tint ?? null).toBeNull();
  });

  it.each(['status', 'priority'] as const)('%s grouping: no tint in either', groupBy => {
    const rows = buildRoadmapExportRows(tree(), { groupBy, colorRule: 'status' });
    expect(rows.every(r => !r.tint)).toBe(true);
  });
});

describe('export project dates equal the marker dates', () => {
  it.each(['2026-01-06', '2026-01-06T00:00:00.000Z', '2026-12-31T23:30:00.000Z'])('%s round-trips to the same calendar day', value => {
    const marker = parseProjectDate(value)!;
    expect(formatDateLocal(marker)).toBe(value.slice(0, 10));
  });
});
