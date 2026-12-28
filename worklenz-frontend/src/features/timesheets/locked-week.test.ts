import { describe, expect, it } from 'vitest';
import {
  announceLockedWeek,
  isLockedWeekError,
  LOCKED_WEEK_EVENT,
  lockedWeekFromBody,
  lockedWeekNotice,
  type ILockedWeek,
} from './locked-week';

const week: ILockedWeek = { weekStart: '2026-12-12', status: 'submitted', ownerId: 'u1', ownerName: 'Mia', openable: true };
const text = (value: ILockedWeek, me = 'u1') => {
  const { message, link } = lockedWeekNotice(value, me);
  const filled = message.defaultValue.replace(/{{(\w+)}}/g, (_, name) => message.values?.[name] ?? '');
  return { filled, link };
};

describe('lockedWeekNotice', () => {
  it('own submitted week: recall it, with a link', () => {
    expect(text(week)).toEqual({
      filled: 'The week of Sat 12 Dec – Fri 18 Dec 2026 is submitted. Recall it to make changes.',
      link: '/worklenz/home/my-timesheet?week=2026-12-12',
    });
  });

  it('own approved week: ask the approver, with a link', () => {
    expect(text({ ...week, status: 'approved' })).toEqual({
      filled: 'The week of Sat 12 Dec – Fri 18 Dec 2026 is approved and locked. Ask your approver to reopen it.',
      link: '/worklenz/home/my-timesheet?week=2026-12-12',
    });
  });

  it.each(['submitted', 'approved'] as const)("someone else's %s week: names them, no link", status => {
    expect(text({ ...week, status }, 'admin')).toEqual({
      filled: `This entry is in Mia's week of Sat 12 Dec – Fri 18 Dec 2026, which is ${status}.`,
      link: null,
    });
  });

  it.each(['submitted', 'approved'] as const)('a %s week outside the window: same text, no link', status => {
    const inside = text({ ...week, status });
    expect(text({ ...week, status, openable: false })).toEqual({ filled: inside.filled, link: null });
  });

  it('a timer reply has no owner and counts as the member’s own', () => {
    expect(text({ weekStart: '2026-12-12', status: 'submitted', openable: true }).link).not.toBeNull();
  });
});

describe('reading and announcing a refusal', () => {
  const body = { code: 'TIMESHEET_LOCKED', ...week };

  it('recognises only the locked body', () => {
    expect(lockedWeekFromBody(body)).toEqual(week);
    expect(lockedWeekFromBody({ code: 'DAILY_TIME_LIMIT_EXCEEDED' })).toBeNull();
    expect(lockedWeekFromBody(null)).toBeNull();
    expect(isLockedWeekError({ response: { data: { body } } })).toBe(true);
    expect(isLockedWeekError(new Error('x'))).toBe(false);
  });

  it('says whether anything took the announcement', () => {
    expect(announceLockedWeek(week)).toBe(false);
    const listener = (event: Event) => event.preventDefault();
    window.addEventListener(LOCKED_WEEK_EVENT, listener);
    expect(announceLockedWeek(week)).toBe(true);
    window.removeEventListener(LOCKED_WEEK_EVENT, listener);
  });
});
