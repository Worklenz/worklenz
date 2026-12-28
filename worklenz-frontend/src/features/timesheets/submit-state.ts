import dayjs from 'dayjs';
import type { IMyTimesheetWeek, ITimesheetErrorBody } from '@/types/timesheets/timesheets.types';
import { formatHours } from './format-hours';

/** A string to translate: key, English fallback and interpolation values. */
export interface Message {
  key: string;
  defaultValue: string;
  values?: Record<string, string>;
}

export interface SubmitState {
  blocked: boolean;
  /** Shown next to the button. */
  hint: Message | null;
  /** Shown on the disabled button. */
  tooltip: Message | null;
}

const message = (key: string, defaultValue: string, values?: Record<string, string>): Message => ({
  key,
  defaultValue,
  values,
});

type SubmitInput = Pick<IMyTimesheetWeek, 'status' | 'canSubmit' | 'requiredSeconds' | 'reportedSeconds'>;

/** What the Submit button says and whether it works. The server decides (`canSubmit`); this only words it. */
export function getSubmitState(week: SubmitInput): SubmitState {
  const { status, canSubmit, requiredSeconds, reportedSeconds } = week;
  const required = formatHours(requiredSeconds);
  const reported = formatHours(reportedSeconds);
  const missing = formatHours(requiredSeconds - reportedSeconds);
  const over = formatHours(reportedSeconds - requiredSeconds);
  const blocked = (hint: Message | null, tooltip: Message): SubmitState => ({ blocked: true, hint, tooltip });

  if (status === 'submitted') {
    return blocked(null, message('submit.tip.submitted', 'This week is already submitted.'));
  }
  if (status === 'approved') {
    return blocked(null, message('submit.tip.approved', 'This week is already approved.'));
  }

  if (canSubmit.allowed) {
    const short = reportedSeconds < requiredSeconds;
    return {
      blocked: false,
      hint: short
        ? message('submit.hint.short', '{{reported}} of {{required}} hrs · you can submit', { reported, required })
        : null,
      tooltip: null,
    };
  }

  switch (canSubmit.code) {
    case 'OVER_REQUIRED':
      return blocked(
        message('submit.hint.over', '{{over}} hrs over {{required}} · remove them to submit', { over, required }),
        message('submit.tip.over', 'The week cannot be more than {{required}} hrs. Remove {{over}} hrs to submit.', {
          over,
          required,
        })
      );
    case 'STRICT_SUBMIT_SHORT':
      return blocked(
        message('submit.hint.strict', '{{missing}} hrs missing', { missing }),
        message('submit.tip.strict', 'Log {{missing}} more hrs to submit (available time must be 0).', { missing })
      );
    case 'NOTHING_LOGGED':
      return blocked(
        message('submit.hint.nothing', 'Log some time first'),
        message('submit.tip.nothing', 'Log some time before you submit.')
      );
    case 'TIMER_RUNNING':
      return blocked(
        message('submit.hint.timer', 'A timer is running'),
        message('submit.tip.timer', 'Stop the running timer before you submit this week.')
      );
    default:
      return blocked(null, message('submit.tip.blocked', canSubmit.message ?? 'This week cannot be submitted.'));
  }
}

const ERRORS: Record<string, string> = {
  OVER_REQUIRED: 'Reported time is above the required hours for this week.',
  NOTHING_LOGGED: 'Nothing is logged for this week.',
  STRICT_SUBMIT_SHORT: 'This workspace requires exactly the required hours to submit.',
  TIMER_RUNNING: 'Stop the running timer before submitting this week.',
  FUTURE_WEEK: 'A week that has not started yet cannot be submitted.',
  INVALID_STATE: 'The status of this week has changed. The latest status is shown now.',
  STALE_VERSION: 'This week changed while you had it open. The latest version is loaded; check it and try again.',
  NOTE_TOO_LONG: 'The note can be at most 2000 characters.',
  WEEK_OUT_OF_RANGE: 'This week is now outside the weeks you can change.',
};

/** The message for a refused submit or recall, from the RTK Query error. */
export function transitionError(error: unknown): Message {
  const data = (error as { data?: { body?: ITimesheetErrorBody } } | undefined)?.data;
  const code = data?.body?.code;
  if (code && ERRORS[code]) return message(`submit.errors.${code}`, ERRORS[code]);
  return message('submit.errors.generic', 'Something went wrong. Try again.');
}

/** "Fri 18 Dec, 23:59" for an instant, in the browser's timezone. */
export const formatStamp = (at: string): string => dayjs(at).format('ddd D MMM, HH:mm');

/** The same, keeping the wall clock the server sent, so the deadline reads in the member's timezone. */
export const formatDeadline = (at: string): string => formatStamp(at.slice(0, 19));
