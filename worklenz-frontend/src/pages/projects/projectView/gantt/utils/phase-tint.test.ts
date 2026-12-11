import { describe, expect, it } from 'vitest';
import type { GanttTask } from '../types/gantt-types';
import { buildPhaseRowTints, getPhaseTint, PHASE_TINT_OPACITY } from './phase-tint';

const header = (id: string, color?: string, phaseId: string | null = id): GanttTask => ({
  id: `phase-${id}`,
  name: id,
  start_date: null,
  end_date: null,
  progress: 0,
  type: 'milestone',
  is_milestone: true,
  phase_id: phaseId,
  color,
});
const task = (id: string, phaseId: string | null, subtasks: GanttTask[] = []): GanttTask => ({
  id,
  name: id,
  start_date: null,
  end_date: null,
  progress: 0,
  phase_id: phaseId,
  children: subtasks,
});

describe('getPhaseTint', () => {
  it('uses 8% in light and 14% in dark', () => {
    expect(getPhaseTint('#3b7ad4', 'light')).toBe('rgba(59, 122, 212, 0.08)');
    expect(getPhaseTint('#3b7ad4', 'dark')).toBe('rgba(59, 122, 212, 0.14)');
    expect(PHASE_TINT_OPACITY).toEqual({ light: 0.08, dark: 0.14 });
  });
  it('accepts 9-char hex by ignoring the alpha part', () => {
    expect(getPhaseTint('#3b7ad4ff', 'light')).toBe('rgba(59, 122, 212, 0.08)');
  });
  it('returns null for missing or invalid colours', () => {
    expect(getPhaseTint(undefined, 'light')).toBeNull();
    expect(getPhaseTint(null, 'dark')).toBeNull();
    expect(getPhaseTint('', 'dark')).toBeNull();
    expect(getPhaseTint('red', 'light')).toBeNull();
  });
});

describe('buildPhaseRowTints', () => {
  const sub = task('s1', 'a');
  const rows = [
    header('a', '#3b7ad4'),
    task('t1', 'a', [sub]),
    { id: 'add-task-phase-a-timeline', isEmptyRow: true },
    header('b'), // phase with no colour
    task('t2', 'b'),
    header('unmapped', undefined, null),
    task('t3', null),
  ];
  const blue = 'rgba(59, 122, 212, 0.08)';

  it('tints header, tasks and expanded subtasks of a coloured phase', () => {
    const out = buildPhaseRowTints(rows, {
      groupingMode: 'phase',
      themeMode: 'light',
      expandedTasks: new Set(['t1']),
    });
    // header, t1, s1 (expanded subtask), add-task row, then the rest
    expect(out).toEqual([blue, blue, blue, null, null, null, null, null]);
  });

  it('omits subtask rows when the parent is collapsed', () => {
    const out = buildPhaseRowTints(rows, { groupingMode: 'phase', themeMode: 'light' });
    expect(out).toHaveLength(7);
    expect(out.slice(0, 2)).toEqual([blue, blue]);
  });

  it('does not tint Unmapped rows even if given a colour', () => {
    const out = buildPhaseRowTints([header('unmapped', '#ff0000', null), task('t', null)], {
      groupingMode: 'phase',
      themeMode: 'light',
    });
    expect(out).toEqual([null, null]);
  });

  it('does not tint phases without a colour', () => {
    const out = buildPhaseRowTints([header('b'), task('t2', 'b')], {
      groupingMode: 'phase',
      themeMode: 'dark',
    });
    expect(out).toEqual([null, null]);
  });

  it.each(['status', 'priority'] as const)('does not tint when grouped by %s', mode => {
    const out = buildPhaseRowTints(rows, {
      groupingMode: mode,
      themeMode: 'light',
      expandedTasks: new Set(['t1']),
    });
    expect(out).toHaveLength(8);
    expect(out.every(t => t === null)).toBe(true);
  });

  it('reflects a colour change on recompute', () => {
    const before = buildPhaseRowTints([header('a', '#3b7ad4')], { groupingMode: 'phase', themeMode: 'light' });
    const after = buildPhaseRowTints([header('a', '#bf4949')], { groupingMode: 'phase', themeMode: 'light' });
    expect(before).not.toEqual(after);
  });
});
