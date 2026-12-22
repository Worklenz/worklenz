import { addDays } from "./task-hours";
import { snapToWeekStart } from "./timesheet-week";
import { TimesheetStatus } from "./timesheet-week.types";

/** Why a week cannot be submitted. Every code except INVALID_STATE is a 422; INVALID_STATE is a 409. */
export type SubmitBlockCode =
  | "INVALID_STATE"
  | "FUTURE_WEEK"
  | "TIMER_RUNNING"
  | "OVER_REQUIRED"
  | "NOTHING_LOGGED"
  | "STRICT_SUBMIT_SHORT";

export const SUBMIT_BLOCK_MESSAGES: Record<SubmitBlockCode, string> = {
  INVALID_STATE: "This week cannot be submitted in its current state.",
  FUTURE_WEEK: "A week that has not started yet cannot be submitted.",
  TIMER_RUNNING: "Stop the running timer before submitting this week.",
  OVER_REQUIRED: "Reported time is above the required hours for this week.",
  NOTHING_LOGGED: "Nothing is logged for this week.",
  STRICT_SUBMIT_SHORT: "This workspace requires exactly the required hours to submit.",
};

export interface SubmitCheckInput {
  status: TimesheetStatus;
  /** The week's first day, YYYY-MM-DD. */
  weekStart: string;
  /** Today in the member's timezone, YYYY-MM-DD. */
  today: string;
  timerRunning: boolean;
  requiredSeconds: number;
  reportedSeconds: number;
  strictSubmit: boolean;
}

/**
 * The first reason a week cannot be submitted, or null. Order: state, future week, running timer,
 * then the numbers (over required, nothing logged, strict not exact). A short week is fine unless
 * strict submit is on.
 */
export function getSubmitBlock(input: SubmitCheckInput): SubmitBlockCode | null {
  if (input.status !== "open" && input.status !== "rejected") return "INVALID_STATE";
  if (input.weekStart > input.today) return "FUTURE_WEEK";
  if (input.timerRunning) return "TIMER_RUNNING";
  if (input.reportedSeconds > input.requiredSeconds) return "OVER_REQUIRED";
  if (input.reportedSeconds === 0 && input.requiredSeconds > 0) return "NOTHING_LOGGED";
  if (input.strictSubmit && input.reportedSeconds !== input.requiredSeconds) return "STRICT_SUBMIT_SHORT";
  return null;
}

export interface WeekWindow {
  /** Oldest week start the member may open. */
  earliest: string;
  /** Newest week start the member may open. */
  latest: string;
  /** The week that contains today. */
  currentWeekStart: string;
}

/** The back/forward window around the week that contains `today`. */
export function getWeekWindow(today: string, weekStartDay: number, backWeeks: number, forwardWeeks: number): WeekWindow {
  const currentWeekStart = snapToWeekStart(today, weekStartDay);
  return {
    earliest: addDays(currentWeekStart, -7 * backWeeks),
    latest: addDays(currentWeekStart, 7 * forwardWeeks),
    currentWeekStart,
  };
}

export const isWeekInWindow = (weekStart: string, window: WeekWindow): boolean =>
  weekStart >= window.earliest && weekStart <= window.latest;
