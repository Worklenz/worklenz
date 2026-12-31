import { beforeEach, describe, expect, it } from 'vitest';
import { parseRoadmapDate } from './date-utils';
import {
  applyPendingDateOverrides,
  beginDateWrite,
  completeDateWrite,
  nextRequestStamp,
  queueDateWrite,
  resetPendingTaskDates,
} from './pending-task-dates';

const A = { start: '2026-01-01', end: '2026-01-02' };
const B = { start: '2026-01-03', end: '2026-01-04' };
const C = { start: '2026-01-05', end: '2026-01-06' };
const task = (dates: typeof A) => [{ id: 't', start_date: dates.start, end_date: dates.end }];

beforeEach(resetPendingTaskDates);

describe('pending task dates', () => {
  it('rolls a failed save back to the last confirmed dates, not the first ones', () => {
    const first = beginDateWrite('t', B.start, B.end, A);
    completeDateWrite('t', first, true, B.start, B.end);
    const second = beginDateWrite('t', C.start, C.end, B);

    expect(completeDateWrite('t', second, false, C.start, C.end)).toEqual(B);
  });

  it('keeps overriding every request made before the save, after a newer one has answered', () => {
    const staleByPhase = nextRequestStamp();
    const staleByStatus = nextRequestStamp();
    const version = beginDateWrite('t', B.start, B.end, A);
    completeDateWrite('t', version, true, B.start, B.end);
    const fresh = nextRequestStamp();

    expect(applyPendingDateOverrides(task(B), fresh)).toEqual(task(B));
    expect(applyPendingDateOverrides(task(A), staleByPhase)).toEqual(task(B));
    expect(applyPendingDateOverrides(task(A), staleByStatus)).toEqual(task(B));
    // Someone else's later change is not hidden.
    expect(applyPendingDateOverrides(task(C), nextRequestStamp())).toEqual(task(C));
  });

  it('runs saves of one task in order, whoever queues them', async () => {
    const order: string[] = [];
    let release!: () => void;
    const first = queueDateWrite('t', async () => {
      await new Promise<void>(resolve => (release = resolve));
      order.push('first');
    });
    const second = queueDateWrite('t', async () => {
      order.push('second');
    });
    await Promise.resolve();
    await Promise.resolve();
    release();
    await Promise.all([first, second]);

    expect(order).toEqual(['first', 'second']);
  });
});

describe('parseRoadmapDate', () => {
  it.each(['2026-01-07', '2026-01-07T00:00:00.000Z', '2026-01-07T00:00:00+00:00'])(
    'reads %s as that calendar day in local time',
    value => {
      const date = parseRoadmapDate(value);
      expect([date.getFullYear(), date.getMonth(), date.getDate()]).toEqual([2026, 0, 7]);
    }
  );

  it('leaves a value with a time of day as an instant', () => {
    const value = '2026-01-06T18:30:00.000Z';
    expect(parseRoadmapDate(value).getTime()).toBe(Date.parse(value));
  });
});
