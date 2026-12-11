/**
 * Phase row tint for the Roadmap — engine-agnostic. Nothing here depends on React or on
 * how the chart paints rows, so it can be ported if the chart engine changes: feed it the
 * flat task list and it returns one tint (or null) per rendered row, in render order.
 */
import type { GanttGroupingMode, GanttTask } from '../types/gantt-types';
import { addAlphaToHex } from './color-utils';

export type PhaseTintThemeMode = 'light' | 'dark';

/** Tint opacity per theme. Design can tune these two values in one place. */
export const PHASE_TINT_OPACITY: Record<PhaseTintThemeMode, number> = {
  light: 0.08,
  dark: 0.14,
};

const HEX_COLOR = /^#?[0-9a-f]{6}$/i;

/** Light tint of a phase colour, or null when there is no usable colour. */
export const getPhaseTint = (
  color: string | null | undefined,
  themeMode: PhaseTintThemeMode
): string | null => {
  if (!color) return null;
  // Accept #rrggbb, and #rrggbbaa (the backend sometimes stores 9-char values).
  const trimmed = color.trim();
  const base = trimmed.length === 9 ? trimmed.slice(0, 7) : trimmed;
  if (!HEX_COLOR.test(base)) return null;
  return addAlphaToHex(base, PHASE_TINT_OPACITY[themeMode === 'dark' ? 'dark' : 'light']);
};

/**
 * The same tint as getPhaseTint, but flattened onto white as an opaque `#rrggbb`, for files
 * (PDF / Excel) that cannot layer a translucent fill over a page background.
 */
export const getPhaseTintHex = (color: string | null | undefined): string | null => {
  if (!color) return null;
  const trimmed = color.trim();
  const base = trimmed.length === 9 ? trimmed.slice(0, 7) : trimmed;
  if (!HEX_COLOR.test(base)) return null;
  const hex = base.replace('#', '');
  const alpha = PHASE_TINT_OPACITY.light;
  const channel = (offset: number) => {
    const value = parseInt(hex.substring(offset, offset + 2), 16);
    return Math.round(value * alpha + 255 * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  };
  return `#${channel(0)}${channel(2)}${channel(4)}`;
};

const isSectionHeader = (task: GanttTask) => task.type === 'milestone' || !!task.is_milestone;

/**
 * One entry per rendered timeline row, in render order: a section header, its tasks, each
 * expanded task's subtasks, and "add task" rows. Rows that must not be tinted are null.
 *
 * Mirrors the row order GanttChart renders (see its `flattenedTasks` + subtask expansion);
 * every row is the same height there, so the result maps 1:1 to row bands.
 */
export const buildPhaseRowTints = (
  rows: Array<GanttTask | { id: string; isEmptyRow: boolean }>,
  options: {
    groupingMode: GanttGroupingMode;
    themeMode: PhaseTintThemeMode;
    expandedTasks?: Set<string>;
  }
): Array<string | null> => {
  const { groupingMode, themeMode, expandedTasks } = options;
  if (groupingMode !== 'phase') {
    const total = rows.reduce((sum, row) => sum + rowCount(row, expandedTasks), 0);
    return new Array<string | null>(total).fill(null);
  }

  // Phase id -> colour, taken from the phase header rows.
  const colorByPhaseId = new Map<string, string>();
  rows.forEach(row => {
    if ('isEmptyRow' in row) return;
    if (isSectionHeader(row) && row.phase_id && row.color) {
      colorByPhaseId.set(row.phase_id, row.color);
    }
  });

  const tintForPhase = (phaseId: string | null | undefined) =>
    phaseId ? getPhaseTint(colorByPhaseId.get(phaseId), themeMode) : null;

  const result: Array<string | null> = [];
  rows.forEach(row => {
    if ('isEmptyRow' in row) {
      // Add-task / add-phase rows are not task or header rows: left untinted.
      result.push(null);
      return;
    }
    // Headers and tasks both carry phase_id; subtasks inherit their parent's phase.
    const tint = tintForPhase(row.phase_id);
    result.push(tint);

    if (!isSectionHeader(row) && expandedTasks?.has(row.id)) {
      const subtasks = row.children ?? row.sub_tasks ?? [];
      subtasks.forEach(() => result.push(tint));
    }
  });
  return result;
};

/** Number of rendered rows a flat entry expands to (itself + expanded subtasks). */
const rowCount = (
  row: GanttTask | { id: string; isEmptyRow: boolean },
  expandedTasks?: Set<string>
): number => {
  if ('isEmptyRow' in row || isSectionHeader(row) || !expandedTasks?.has(row.id)) return 1;
  return 1 + (row.children ?? row.sub_tasks ?? []).length;
};
