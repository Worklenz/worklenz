import { describe, expect, it } from 'vitest';
import { approvedLeaveTotal, availableByDay, dayHours, groupByProject, isFullLeaveDay } from './review-grid';
import { makeDetail } from './test-support';
import type { ITimesheetGridRow } from '@/types/timesheets/timesheets.types';

const H = 3600;

/** Sat and Sun are off; Mon to Fri work. */
const week = (logged: number[], leave: number[] = [], holiday?: number) =>
  makeDetail().days.map((day, index) => ({
    ...day,
    isHoliday: index === holiday,
    loggedSeconds: (logged[index] ?? 0) * H,
    leaveSeconds: (leave[index] ?? 0) * H,
  }));

describe('availableByDay', () => {
  it('spreads the required time over working days and subtracts logs and leave', () => {
    const days = week([0, 0, 8, 5, 10, 0, 0], [0, 0, 0, 0, 0, 8, 2]);
    const result = availableByDay({ days, requiredSeconds: 40 * H, countTimeOff: true, dailySeconds: 8 * H });
    expect(Object.values(result).map(seconds => seconds / H)).toEqual([0, 0, 0, 3, 0, 0, 6]);
  });

  it('gives a holiday nothing, and ignores leave when the week does not count it', () => {
    const days = week([], [0, 0, 8], 3);
    const result = availableByDay({ days, requiredSeconds: 32 * H, countTimeOff: false, dailySeconds: 8 * H });
    // The full leave day asks for nothing; the three remaining working days share the 32 hrs.
    const hours = Object.values(result).map(seconds => Math.round((seconds / H) * 100) / 100);
    expect(hours).toEqual([0, 0, 0, 0, 10.67, 10.67, 10.67]);
  });
});

describe('dayHours when leave is taken off Required', () => {
  const asked = (leave: number[], required: number) =>
    Object.values(
      dayHours({ days: week([], leave), requiredSeconds: required * H, countTimeOff: false, dailySeconds: 8 * H })
    ).map(seconds => Math.round((seconds / H) * 100) / 100);

  it('asks nothing on a full leave day, the rest of the day on a part day, and shares the remainder', () => {
    // Mon full, Tue 4 h, 28 required.
    expect(asked([0, 0, 8, 4], 28)).toEqual([0, 0, 0, 4, 8, 8, 8]);
  });

  it('shares a weekly override over the days without leave', () => {
    expect(asked([0, 0, 0, 4], 26)).toEqual([0, 0, 5.5, 4, 5.5, 5.5, 5.5]);
  });

  it('scales part days down when they would ask more than Required', () => {
    // Five 4 h days would ask 20; a 30 h override less 20 h of leave leaves 10.
    expect(asked([0, 0, 4, 4, 4, 4, 4], 10)).toEqual([0, 0, 2, 2, 2, 2, 2]);
  });

  it('asks nothing in a week that is all leave', () => {
    expect(asked([0, 0, 8, 8, 8, 8, 8], 0)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  it('knows a full leave day from a part day, and totals approved leave', () => {
    const [, , full, part] = week([], [0, 0, 8, 7.5]);
    expect(isFullLeaveDay(full, 8 * H)).toBe(true);
    expect(isFullLeaveDay(part, 8 * H)).toBe(false);
    expect(
      approvedLeaveTotal({ approved: [{ date: 'a', seconds: 8 * H }, { date: 'b', seconds: 4 * H }], pending: [{ date: 'c', seconds: 8 * H }] })
    ).toBe(12 * H);
  });
});

describe('groupByProject', () => {
  it('keeps the order and puts the tasks of a project together', () => {
    const row = (taskId: string, projectId: string) =>
      ({
        taskId,
        projectId,
        projectName: projectId,
        projectColor: null,
        teamName: null,
      }) as ITimesheetGridRow;
    const projects = groupByProject([row('a', 'p1'), row('b', 'p1'), row('c', 'p2')]);
    expect(projects.map(project => [project.projectId, project.tasks.length])).toEqual([
      ['p1', 2],
      ['p2', 1],
    ]);
  });
});
