/**
 * Phase band for the Roadmap: on a phase's header row only, a tinted bar that runs from the
 * phase's start date to its end date, the way a summary bar looks in a Gantt chart. Task and
 * subtask rows are never tinted.
 *
 * Nothing here depends on React or on how the chart paints, so it can be ported if the chart
 * engine changes. The screen and the Excel / PDF export both take their colours from here.
 */
import type { GanttGroupingMode, GanttTask } from '../types/gantt-types';
import { addAlphaToHex } from './color-utils';

export type PhaseTintThemeMode = 'light' | 'dark';

/** Fill opacity of the band per theme. Design can tune these two values in one place. */
export const PHASE_BAND_OPACITY: Record<PhaseTintThemeMode, number> = {
  light: 0.3,
  dark: 0.4,
};

export interface PhaseBandColors {
  /** Fill of the bar. */
  fill: string;
  /** Solid phase colour, used for the line along the top of the bar. */
  line: string;
}

const HEX_COLOR = /^#?[0-9a-f]{6}$/i;

/** `#rrggbb` (lower case) from `#rrggbb` or `#rrggbbaa`, or null when it is not a usable colour. */
const baseHex = (color: string | null | undefined): string | null => {
  if (!color) return null;
  const trimmed = color.trim();
  // The backend sometimes stores 9-char values (a colour plus an alpha byte).
  const base = trimmed.length === 9 ? trimmed.slice(0, 7) : trimmed;
  if (!HEX_COLOR.test(base)) return null;
  return `#${base.replace('#', '').toLowerCase()}`;
};

/** Band colours for the screen (translucent, so the grid shows through), or null without a usable colour. */
export const getPhaseBand = (
  color: string | null | undefined,
  themeMode: PhaseTintThemeMode
): PhaseBandColors | null => {
  const base = baseHex(color);
  if (!base) return null;
  return {
    fill: addAlphaToHex(base, PHASE_BAND_OPACITY[themeMode === 'dark' ? 'dark' : 'light']),
    line: base,
  };
};

/**
 * The same band as getPhaseBand, with the fill flattened onto white as an opaque `#rrggbb`, for files
 * (PDF / Excel) that cannot layer a translucent fill over a page background.
 */
export const getPhaseBandHex = (color: string | null | undefined): PhaseBandColors | null => {
  const base = baseHex(color);
  if (!base) return null;
  const hex = base.replace('#', '');
  const alpha = PHASE_BAND_OPACITY.light;
  const channel = (offset: number) => {
    const value = parseInt(hex.substring(offset, offset + 2), 16);
    return Math.round(value * alpha + 255 * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  };
  return { fill: `#${channel(0)}${channel(2)}${channel(4)}`, line: base };
};

const isSectionHeader = (task: GanttTask) => task.type === 'milestone' || !!task.is_milestone;

/**
 * Does this row get a band? Only a real phase header, under Phase grouping, with a usable colour and
 * both dates. "Unmapped" (no phase_id) and Status / Priority group headers never do.
 */
export const isPhaseBandRow = (task: GanttTask, groupingMode: GanttGroupingMode): boolean =>
  groupingMode === 'phase' &&
  isSectionHeader(task) &&
  !!task.phase_id &&
  task.id !== 'phase-unmapped' &&
  baseHex(task.color) !== null &&
  !!task.start_date &&
  !!task.end_date;

/** The band for a row, or null when the row gets none (see isPhaseBandRow). */
export const getPhaseBandForRow = (
  task: GanttTask,
  groupingMode: GanttGroupingMode,
  themeMode: PhaseTintThemeMode
): PhaseBandColors | null => (isPhaseBandRow(task, groupingMode) ? getPhaseBand(task.color, themeMode) : null);
