/**
 * Deadlines are stored as minutes from the first instant after the week, so -1 is 23:59 on its last day.
 * On screen they are a weekday and a time; day 0 is the week's last day.
 */
const DAY = 1440;
const WEEK = 7 * DAY;

export const toDayAndTime = (offset: number): { day: number; time: string } => {
  const minutes = offset + DAY;
  const day = Math.floor(minutes / DAY);
  const inDay = minutes - day * DAY;
  const two = (value: number) => String(value).padStart(2, '0');
  return { day: day % 7, time: `${two(Math.floor(inDay / 60))}:${two(inDay % 60)}` };
};

/** The submission deadline: within the seven days that start on the week's last day. */
export const toOffset = (day: number, time: string): number => {
  const [hours, minutes] = time.split(':').map(Number);
  return day * DAY + hours * 60 + minutes - DAY;
};

/** The approval deadline: the first such weekday and time at or after the submission deadline. */
export const toApprovalOffset = (day: number, time: string, submitOffset: number): number => {
  const offset = toOffset(day, time);
  return offset < submitOffset ? offset + WEEK : offset;
};

/** 0 (Sunday) to 6 for a day of the deadline week, given the day the week starts on. */
export const weekdayOf = (day: number, weekStartDay: number): number =>
  (weekStartDay + 6 + day) % 7;
