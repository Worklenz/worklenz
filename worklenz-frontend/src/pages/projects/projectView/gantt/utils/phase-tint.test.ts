import { describe, expect, it } from 'vitest';
import type { GanttTask } from '../types/gantt-types';
import {
  getPhaseBand,
  getPhaseBandForRow,
  getPhaseBandHex,
  isPhaseBandRow,
  PHASE_BAND_OPACITY,
} from './phase-tint';

const header = (
  id: string,
  color?: string,
  phaseId: string | null = id,
  dates: [string, string] | null = ['2026-03-02', '2026-03-10']
): GanttTask => ({
  id: `phase-${id}`,
  name: id,
  start_date: dates ? new Date(dates[0]) : null,
  end_date: dates ? new Date(dates[1]) : null,
  progress: 0,
  type: 'milestone',
  is_milestone: true,
  phase_id: phaseId,
  color,
});

describe('getPhaseBand', () => {
  it('fills at 30% in light and 40% in dark, with a solid line in the phase colour', () => {
    expect(PHASE_BAND_OPACITY).toEqual({ light: 0.3, dark: 0.4 });
    expect(getPhaseBand('#3b7ad4', 'light')).toEqual({ fill: 'rgba(59, 122, 212, 0.3)', line: '#3b7ad4' });
    expect(getPhaseBand('#3b7ad4', 'dark')).toEqual({ fill: 'rgba(59, 122, 212, 0.4)', line: '#3b7ad4' });
  });
  it('accepts 9-char hex by ignoring the alpha part', () => {
    expect(getPhaseBand('#3B7AD4ff', 'light')).toEqual({ fill: 'rgba(59, 122, 212, 0.3)', line: '#3b7ad4' });
  });
  it('returns null for missing or invalid colours', () => {
    for (const bad of [undefined, null, '', 'red', 'url(javascript:1)']) {
      expect(getPhaseBand(bad, 'light')).toBeNull();
      expect(getPhaseBandHex(bad)).toBeNull();
    }
  });
});

describe('getPhaseBandHex', () => {
  it('flattens the light fill onto white as an opaque hex, and keeps the line colour', () => {
    // 0.3 * 82/196/26 + 0.7 * 255
    expect(getPhaseBandHex('#52c41a')).toEqual({ fill: '#cbedba', line: '#52c41a' });
  });
});

describe('isPhaseBandRow / getPhaseBandForRow', () => {
  it('bands a coloured, dated phase header under Phase grouping', () => {
    expect(isPhaseBandRow(header('a', '#3b7ad4'), 'phase')).toBe(true);
    expect(getPhaseBandForRow(header('a', '#3b7ad4'), 'phase', 'light')?.line).toBe('#3b7ad4');
  });
  it('gives task and subtask rows no band', () => {
    const t: GanttTask = { id: 't1', name: 't1', start_date: new Date(), end_date: new Date(), progress: 0, phase_id: 'a', color: '#3b7ad4' };
    expect(isPhaseBandRow(t, 'phase')).toBe(false);
  });
  it('gives Unmapped no band, even with a colour', () => {
    expect(isPhaseBandRow({ ...header('unmapped', '#ff0000', null), id: 'phase-unmapped' }, 'phase')).toBe(false);
  });
  it('gives a phase without a colour, or without dates, no band', () => {
    expect(isPhaseBandRow(header('b'), 'phase')).toBe(false);
    expect(isPhaseBandRow(header('c', '#3b7ad4', 'c', null), 'phase')).toBe(false);
  });
  it.each(['status', 'priority'] as const)('gives no band when grouped by %s', mode => {
    expect(isPhaseBandRow(header('a', '#3b7ad4'), mode)).toBe(false);
  });
  it('reflects a colour change on recompute', () => {
    expect(getPhaseBandForRow(header('a', '#3b7ad4'), 'phase', 'light')).not.toEqual(
      getPhaseBandForRow(header('a', '#bf4949'), 'phase', 'light')
    );
  });
});
