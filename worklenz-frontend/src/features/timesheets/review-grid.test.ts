import { describe, expect, it } from 'vitest';
import { availableByDay, groupByProject } from './review-grid';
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
    const result = availableByDay({ days, requiredSeconds: 40 * H, leaveSeconds: 10 * H });
    expect(Object.values(result).map(seconds => seconds / H)).toEqual([0, 0, 0, 3, 0, 0, 6]);
  });

  it('gives a holiday nothing, and ignores leave when the week does not count it', () => {
    const days = week([], [0, 0, 8], 3);
    const result = availableByDay({ days, requiredSeconds: 32 * H, leaveSeconds: 0 });
    expect(Object.values(result).map(seconds => seconds / H)).toEqual([0, 0, 8, 0, 8, 8, 8]);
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
