import { hoursToSeconds } from './format-hours';

const MAX_SECONDS = 24 * 3600;

export type ParsedHours = { ok: true; seconds: number } | { ok: false; reason: 'invalid' | 'tooLarge' };

/**
 * Reads what a person types into a cell: "2", "1.5", "1,5", ".25", "1:30" or empty (clear the cell).
 * The result is whole minutes in seconds. Anything else, a negative number or more than 24 hours is refused.
 */
export function parseHours(input: string | number | null | undefined): ParsedHours {
  if (input === null || input === undefined) return { ok: true, seconds: 0 };
  const text = String(input).trim().replace(',', '.');
  if (text === '') return { ok: true, seconds: 0 };

  let hours: number;
  const clock = /^(\d+):([0-5]?\d)$/.exec(text);
  if (clock) {
    hours = Number(clock[1]) + Number(clock[2]) / 60;
  } else if (/^(\d+(\.\d*)?|\.\d+)$/.test(text)) {
    hours = Number(text);
  } else {
    return { ok: false, reason: 'invalid' };
  }

  const seconds = hoursToSeconds(hours);
  if (seconds > MAX_SECONDS) return { ok: false, reason: 'tooLarge' };
  return { ok: true, seconds };
}
