import { describe, expect, it } from 'vitest';
import fixtureFile from './task-hours.fixtures.json';
import { TaskHoursInput, createWorkingCalendar, taskHoursByDay, taskHoursForMemberOnDay } from '../task-hours';

type Fixture = {
  name: string;
  calendar?: { workingDays: string[]; holidays: string[] };
  task: TaskHoursInput;
  member: string;
  from: string;
  to: string;
  expected: Record<string, number>;
};

// The same fixtures the backend test runs: both copies of the util must agree on every case.
describe('task hours (shared fixtures)', () => {
  (fixtureFile.cases as unknown as Fixture[]).forEach(fixture => {
    it(fixture.name, () => {
      const cal = createWorkingCalendar(fixture.calendar ?? fixtureFile.calendar);
      const result = taskHoursByDay(fixture.task, fixture.member, fixture.from, fixture.to, cal);
      expect(Object.keys(result)).toEqual(Object.keys(fixture.expected));
      for (const [day, hours] of Object.entries(fixture.expected)) {
        expect(result[day]).toBeCloseTo(hours, 9);
        expect(taskHoursForMemberOnDay(fixture.task, fixture.member, day, cal)).toBeCloseTo(hours, 9);
      }
    });
  });
});
