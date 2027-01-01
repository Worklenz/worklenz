import { describe, expect, it } from 'vitest';
import { derivePhaseDates } from './phase-dates';

const d = (iso: string) => new Date(iso).getTime();

describe('derivePhaseDates', () => {
  it('runs from the earliest task start to the latest task end', () => {
    const out = derivePhaseDates(
      [
        { start_date: '2026-03-05', end_date: '2026-03-09' },
        { start_date: '2026-03-02', end_date: '2026-03-04' },
        { start_date: '2026-03-08', end_date: '2026-03-20' },
      ],
      { start_date: '2026-01-01', end_date: '2026-01-02' }
    );
    expect(out.start?.getTime()).toBe(d('2026-03-02'));
    expect(out.end?.getTime()).toBe(d('2026-03-20'));
  });

  it('includes subtasks, which can extend the span', () => {
    const out = derivePhaseDates(
      [
        {
          start_date: '2026-03-05',
          end_date: '2026-03-09',
          subtasks: [{ start_date: '2026-03-01', end_date: '2026-03-25' }],
        },
      ],
      {}
    );
    expect(out.start?.getTime()).toBe(d('2026-03-01'));
    expect(out.end?.getTime()).toBe(d('2026-03-25'));
  });

  it('follows a task that moves', () => {
    const phase = { start_date: null, end_date: null };
    const before = derivePhaseDates([{ start_date: '2026-03-05', end_date: '2026-03-09' }], phase);
    const after = derivePhaseDates([{ start_date: '2026-03-12', end_date: '2026-03-16' }], phase);
    expect(after.start!.getTime()).toBeGreaterThan(before.start!.getTime());
    expect(after.end?.getTime()).toBe(d('2026-03-16'));
  });

  it('ignores tasks without both dates', () => {
    const out = derivePhaseDates(
      [
        { start_date: '2026-03-05', end_date: null },
        { start_date: null, end_date: null },
        { start_date: '2026-03-06', end_date: '2026-03-07' },
      ],
      {}
    );
    expect(out.start?.getTime()).toBe(d('2026-03-06'));
    expect(out.end?.getTime()).toBe(d('2026-03-07'));
  });

  it('falls back to the phase own dates when no task is dated', () => {
    const out = derivePhaseDates([{ start_date: null, end_date: null }], {
      start_date: '2026-02-01',
      end_date: '2026-02-10',
    });
    expect(out.start?.getTime()).toBe(d('2026-02-01'));
    expect(out.end?.getTime()).toBe(d('2026-02-10'));
  });

  it('has no span when nothing is dated and the phase has only one date', () => {
    expect(derivePhaseDates([], { start_date: '2026-02-01', end_date: null })).toEqual({ start: null, end: null });
    expect(derivePhaseDates([], {})).toEqual({ start: null, end: null });
  });
});
