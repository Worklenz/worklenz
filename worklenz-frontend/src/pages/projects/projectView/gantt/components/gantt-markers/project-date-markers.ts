// Pure maths for the project start / end markers on the Roadmap. No React, no store, so it
// can be tested directly and survives a change of chart engine: all it needs is something
// that maps a date range to pixels (UnifiedTimelineCalculator today).

export type ProjectDateMarkerKind = 'start' | 'end';

export interface MarkerPositionSource {
  calculateTaskPosition(
    startDate: Date | null,
    endDate: Date | null
  ): { left: number; width: number; isValid: boolean };
}

export interface ProjectDateMarker {
  kind: ProjectDateMarkerKind;
  date: Date;
  /** Pixel offset from the left edge of the timeline. */
  x: number;
  label: string;
  /** Which header row the label sits on; >0 when it would otherwise overlap another label. */
  stack: number;
  /** Label opens to the left of its dot (used when it would run past the right edge). */
  flip: boolean;
}

export const MARKER_ROW_HEIGHT = 18;
const LABEL_CHAR_WIDTH = 6;
const LABEL_PADDING = 18; // dot + gaps
const LABEL_GAP = 6;

/**
 * Project dates are plain DATE values ("2026-01-06", sometimes with a time suffix). Read the
 * calendar day straight from the string so a time zone can never shift it to the day before.
 */
export const parseProjectDate = (value?: string | Date | null): Date | null => {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? null
      : new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match) {
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const fallback = new Date(value);
  return Number.isNaN(fallback.getTime())
    ? null
    : new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate());
};

/** Widen a scroll range so it always contains both project dates (whole months, like the rest). */
export const extendRangeWithProjectDates = (
  range: { start: Date; end: Date },
  projectStart: Date | null,
  projectEnd: Date | null
): { start: Date; end: Date } => {
  let { start, end } = range;
  for (const date of [projectStart, projectEnd]) {
    if (!date) continue;
    if (date < start) start = new Date(date.getFullYear(), date.getMonth(), 1);
    if (date > end) {
      end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
      end.setHours(23, 59, 59, 999);
    }
  }
  return start === range.start && end === range.end ? range : { start, end };
};

const estimateLabelWidth = (label: string) => label.length * LABEL_CHAR_WIDTH + LABEL_PADDING;

interface ComputeArgs {
  calculator: MarkerPositionSource | null | undefined;
  totalWidth: number;
  startDate: Date | null;
  endDate: Date | null;
  labels: { start: string; end: string };
}

export const computeProjectDateMarkers = ({
  calculator,
  totalWidth,
  startDate,
  endDate,
  labels,
}: ComputeArgs): ProjectDateMarker[] => {
  if (!calculator) return [];

  const markers: ProjectDateMarker[] = [];
  const add = (kind: ProjectDateMarkerKind, date: Date | null) => {
    if (!date) return;
    const position = calculator.calculateTaskPosition(date, date);
    if (!position.isValid) return;
    // The start line sits on the left edge of its day, the end line on the right edge of its
    // day, so the two bracket the days the project actually covers.
    const x = kind === 'start' ? position.left : position.left + position.width;
    markers.push({ kind, date, x, label: labels[kind], stack: 0, flip: false });
  };
  add('start', startDate);
  add('end', endDate);

  markers.sort((a, b) => a.x - b.x);
  const occupied: Array<Array<{ from: number; to: number }>> = [];
  for (const marker of markers) {
    const width = estimateLabelWidth(marker.label);
    marker.flip = totalWidth > 0 && marker.x + width > totalWidth;
    const from = marker.flip ? marker.x - width : marker.x;
    const to = marker.flip ? marker.x : marker.x + width;
    let row = 0;
    while (occupied[row]?.some(span => from < span.to + LABEL_GAP && to > span.from - LABEL_GAP)) {
      row += 1;
    }
    (occupied[row] ??= []).push({ from, to });
    marker.stack = row;
  }
  return markers;
};

export const markerStripHeight = (markers: ProjectDateMarker[]): number =>
  markers.length === 0 ? 0 : (Math.max(...markers.map(m => m.stack)) + 1) * MARKER_ROW_HEIGHT;
