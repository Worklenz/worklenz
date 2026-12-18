// #2610: the export must show what the screen shows. Both are built from the SAME task list;
// this file compares the on-screen resolvers (resolveTaskBarColor, getPhaseBandForRow,
// parseProjectDate) with the rows the export builder sends to the file renderer.
import { describe, expect, it } from 'vitest';
import type { GanttTask } from '../types/gantt-types';
import { buildRoadmapExportRows, EXPORT_NEUTRAL_COLOR, EXPORT_NONE_COLOR } from './roadmap-export';
import { getPhaseBandForRow, getPhaseBandHex } from './phase-tint';
import { resolveTaskBarColor, TASK_COLOR_RULES } from './task-bar-color';
import { formatDateLocal } from './date-utils';
import { parseProjectDate } from '../components/gantt-markers/project-date-markers';

const PROJECT = '#1890ff';
const base = (o: Partial<GanttTask>): GanttTask => ({
  id: 'x', name: 'x', start_date: new Date(2026, 2, 2), end_date: new Date(2026, 2, 9), progress: 0, type: 'task', dependencies: [], ...o,
});
const header = (id: string, name: string, color: string | undefined, phaseId: string | null): GanttTask =>
  base({ id: `phase-${id}`, name, type: 'milestone', is_milestone: true, color, phase_id: phaseId });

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
// Flatten an on-screen rgba(r,g,b,a) fill onto white, the way a PDF has to.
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

describe('export band equals on-screen band', () => {
  const bandOnScreen = (tasks: GanttTask[], mode: 'phase' | 'status' | 'priority' = 'phase') =>
    new Map(tasks.map(t => [t.name, getPhaseBandForRow(t, mode, 'light')]));

  it('Phase grouping: only the coloured, dated phase header has a band, with the same colours', () => {
    const tasks = tree();
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: 'status', projectColor: PROJECT });
    const screen = bandOnScreen(tasks);
    const exportTint = new Map(rows.map(r => [r.name, r.tint ?? null]));
    const alpha = screen.get('Alpha')!;
    expect(alpha.line).toBe('#52c41a');
    expect(alpha.fill).toBe('rgba(82, 196, 26, 0.3)');
    expect(exportTint.get('Alpha')).toBe(flattenRgba(alpha.fill));
    expect(exportTint.get('Alpha')).toBe(getPhaseBandHex('#52c41a')!.fill);
    expect(rows.find(r => r.name === 'Alpha')!.color).toBe(alpha.line);
    // Nothing else is banded, on screen or in the file.
    for (const name of ['T1', 'Sub', 'T2', 'Beta (no colour)', 'T3', 'Unmapped', 'T4']) {
      expect(screen.get(name) ?? null).toBeNull();
      expect(exportTint.get(name) ?? null).toBeNull();
    }
  });

  it('a phase with no colour has no band in either', () => {
    const rows = buildRoadmapExportRows(tree(), { groupBy: 'phase', colorRule: 'status' });
    expect(rows.find(r => r.name === 'Beta (no colour)')!.tint ?? null).toBeNull();
  });

  it('Unmapped given a colour still has no band in either', () => {
    const tasks = tree();
    tasks[5].color = '#ff0000';
    tasks[5].start_date = new Date(2026, 2, 2);
    tasks[5].end_date = new Date(2026, 2, 9);
    expect(getPhaseBandForRow(tasks[5], 'phase', 'light')).toBeNull();
    const rows = buildRoadmapExportRows(tasks, { groupBy: 'phase', colorRule: 'status' });
    expect(rows.find(r => r.name === 'Unmapped')!.tint ?? null).toBeNull();
  });

  it.each(['status', 'priority'] as const)('%s grouping: no band in either', groupBy => {
    const tasks = tree();
    expect([...bandOnScreen(tasks, groupBy).values()].every(v => v === null)).toBe(true);
    const rows = buildRoadmapExportRows(tasks, { groupBy, colorRule: 'status' });
    expect(rows.every(r => !r.tint)).toBe(true);
  });
});
