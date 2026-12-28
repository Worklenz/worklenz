import dayjs from 'dayjs';
import type { Message } from './submit-state';
import { formatWeekLabel } from './week-label';

/** What a TIMESHEET_LOCKED refusal says about the week, from the 409 body or a timer reply. */
export interface ILockedWeek {
  weekStart: string;
  status: 'submitted' | 'approved';
  /** Absent on timer replies: a timer is always the signed-in member's own. */
  ownerId?: string;
  ownerName?: string | null;
  /** Inside the back and forward window, so My Timesheet can show it. */
  openable?: boolean;
}

export const LOCKED_WEEK_CODE = 'TIMESHEET_LOCKED';
export const LOCKED_WEEK_EVENT = 'worklenz:timesheet-locked';

/** The locked week in a 409 response body, or null for any other body. */
export function lockedWeekFromBody(body: unknown): ILockedWeek | null {
  const data = body as (Partial<ILockedWeek> & { code?: string }) | null | undefined;
  if (data?.code !== LOCKED_WEEK_CODE || !data.weekStart || !data.status) return null;
  const { weekStart, status, ownerId, ownerName, openable } = data;
  return { weekStart, status, ownerId, ownerName, openable };
}

/** True for an axios error from a write into a locked week, which the app shell has already explained. */
export const isLockedWeekError = (error: unknown): boolean =>
  lockedWeekFromBody((error as { response?: { data?: { body?: unknown } } })?.response?.data?.body) !== null;

/** Hands the refusal to the app shell. False when nothing is listening, so the caller can fall back. */
export function announceLockedWeek(week: ILockedWeek): boolean {
  const event = new CustomEvent<ILockedWeek>(LOCKED_WEEK_EVENT, { detail: week, cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

export interface LockedWeekNotice {
  message: Message;
  /** My Timesheet on that week; null for someone else's week or one outside the window. */
  link: string | null;
}

export function lockedWeekNotice(week: ILockedWeek, currentUserId: string | undefined): LockedWeekNotice {
  const range = formatWeekLabel(week.weekStart, dayjs(`${week.weekStart}T00:00:00`).add(6, 'day').format('YYYY-MM-DD'));
  const approved = week.status === 'approved';

  if (week.ownerId && week.ownerId !== currentUserId) {
    const values = { name: week.ownerName || 'another member', range };
    return {
      message: approved
        ? {
            key: 'locked.otherApproved',
            defaultValue: "This entry is in {{name}}'s week of {{range}}, which is approved.",
            values,
          }
        : {
            key: 'locked.otherSubmitted',
            defaultValue: "This entry is in {{name}}'s week of {{range}}, which is submitted.",
            values,
          },
      link: null,
    };
  }

  return {
    message: approved
      ? {
          key: 'locked.ownApproved',
          defaultValue: 'The week of {{range}} is approved and locked. Ask your approver to reopen it.',
          values: { range },
        }
      : {
          key: 'locked.ownSubmitted',
          defaultValue: 'The week of {{range}} is submitted. Recall it to make changes.',
          values: { range },
        },
    link: week.openable ? `/worklenz/home/my-timesheet?week=${week.weekStart}` : null,
  };
}
